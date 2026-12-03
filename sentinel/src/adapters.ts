import { randomBytes } from "crypto"
import * as fs from "fs"
import * as path from "path"
import { tripwire } from "./text"

export const COVERAGE = ["complete", "partial", "unavailable", "failed", "empty", "unknown"] as const
export type Coverage = (typeof COVERAGE)[number]
export type SourceName = "slack" | "salesforce" | "jira"

export interface AdapterResponse {
  source: SourceName
  workspaceId: string
  agencyScope: string
  operation: string
  snapshotId: string
  recordIds: string[]
  provenance: string[]
  evidenceAvailableAt: string[]
  retrievedAt: string
  coverage: Coverage
  validationFailures: string[]
  excludedCount: number
  missing: string[]
  records: Record<string, unknown>
}

export interface AppliedGrant {
  workspaceId: string
  accountId: string
}

interface AdapterContext {
  workspaceId: string
  agencyId: string
  accountId?: string
  grant?: AppliedGrant
}

const sealedGrants = new WeakSet<AppliedGrant>()

export function sealAppliedIdentity(workspaceId: string, accountId: string): AppliedGrant {
  const grant = { workspaceId, accountId }
  sealedGrants.add(grant)
  return grant
}

function grantedAccount(context: AdapterContext): string {
  const grant = context.grant
  if (!grant || !sealedGrants.has(grant)) return ""
  if (grant.workspaceId !== context.workspaceId || grant.accountId.length === 0) return ""
  if (context.accountId && context.accountId !== grant.accountId) return ""
  return grant.accountId
}

interface AdapterLogEntry {
  source: string
  operation: string
  file: string
}

const log: AdapterLogEntry[] = []

export function resetAdapterLog(): void {
  log.splice(0, log.length)
}

export function readAdapterLog(): AdapterLogEntry[] {
  return log.map((entry) => ({ source: entry.source, operation: entry.operation, file: entry.file }))
}

export function datasetDirectory(datasetId: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(datasetId)) throw new Error("dataset is not allowed")
  const root = path.resolve(__dirname, "..", "fixtures")
  const dir = path.resolve(root, datasetId)
  const relative = path.relative(root, dir)
  if (relative !== datasetId || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("dataset path escapes the fixture directory")
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error("dataset is missing")
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error("dataset path escapes the fixture directory")
  const realRoot = fs.realpathSync(root)
  const realDir = fs.realpathSync(dir)
  const contained = path.relative(realRoot, realDir)
  if (contained !== datasetId || contained.startsWith("..") || path.isAbsolute(contained)) throw new Error("dataset path escapes the fixture directory")
  return dir
}

export function retrieveConversation(root: string, context: AdapterContext): AdapterResponse {
  return readPrimary(root, context, "slack", "conversation", "conversation.json", (value) => {
    if (!isRecord(value) || typeof value.conversationId !== "string" || !Array.isArray(value.messages)) return null
    const ids = value.messages.filter((item) => isRecord(item) && typeof item.messageId === "string").map((item) => (item as { messageId: string }).messageId)
    return { records: { "conversation.json": value }, recordIds: [value.conversationId].concat(ids), evidenceAvailableAt: stamps(value.messages), coverage: ids.length === 0 ? "empty" : "complete" }
  })
}

export function retrieveIdentity(root: string, context: AdapterContext): AdapterResponse {
  return readPrimary(root, context, "salesforce", "identity_lookup", "identity.json", (value) => {
    if (!isRecord(value) || typeof value.lookupId !== "string" || !Array.isArray(value.candidates)) return null
    const ids = value.candidates.filter((item) => isRecord(item) && typeof item.candidateId === "string").map((item) => (item as { candidateId: string }).candidateId)
    const coverage: Coverage = ids.length === 0 ? "empty" : ids.length === 1 ? "complete" : "partial"
    return { records: { "identity.json": value }, recordIds: [value.lookupId].concat(ids), evidenceAvailableAt: typeof value.evidenceAvailableAt === "string" ? [value.evidenceAvailableAt] : [], coverage }
  })
}

export function retrieveCases(root: string, context: AdapterContext): AdapterResponse {
  const accountId = grantedAccount(context)
  if (!accountId) return unread(context, "salesforce", "cases", "identity is not confirmed")
  return readPrimary(root, context, "salesforce", "cases", "cases.json", (value) => normalizeCases(value, accountId))
}

export function retrieveRelated(root: string, context: AdapterContext, keptIds: string[]): AdapterResponse {
  if (!grantedAccount(context)) return unread(context, "salesforce", "related", "identity is not confirmed")
  const response = unread(context, "salesforce", "related", "")
  response.validationFailures = []
  response.coverage = "complete"
  const kept = new Set(keptIds)
  const names = ["tags.json", "duplicates.json", "status.json", "contributions.json", "history.json"]
  for (const name of names) {
    const loaded = readJson(root, "salesforce", "related", name)
    if (loaded.kind === "missing") {
      response.missing.push(name)
      response.coverage = "partial"
      continue
    }
    if (loaded.kind === "failed") {
      response.validationFailures.push(loaded.reason)
      response.coverage = "partial"
      continue
    }
    const filtered = filterRelated(name, loaded.value, kept)
    response.excludedCount += filtered.excludedCount
    response.records[name] = filtered.value
    response.evidenceAvailableAt = response.evidenceAvailableAt.concat(filtered.stamps)
    response.provenance.push(name)
  }
  return response
}

export function retrieveIssues(root: string, context: AdapterContext): AdapterResponse {
  const accountId = grantedAccount(context)
  if (!accountId) return unread(context, "jira", "issues", "identity is not confirmed")
  return readPrimary(root, context, "jira", "issues", "jira.json", (value) => normalizeIssues(value, accountId))
}

export function retrieveLaterStatus(datasetId: string, context: AdapterContext): AdapterResponse {
  if (!grantedAccount(context)) return unread(context, "salesforce", "later_status", "identity is not confirmed")
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(datasetId)) return unread(context, "salesforce", "later_status", "dataset is not allowed")
  const root = path.resolve(__dirname, "..", "supplements")
  return readPrimary(root, context, "salesforce", "later_status", datasetId + ".json", (value) => {
    if (!isRecord(value) || value.fictional !== true || !Array.isArray(value.updates)) return null
    const records: Record<string, unknown> = { "later-status.json": value }
    if (Array.isArray(value.tags)) records["later-tags.json"] = { tags: value.tags }
    return { records, recordIds: value.updates.filter((item) => isRecord(item) && typeof item.updateId === "string").map((item) => (item as { updateId: string }).updateId), evidenceAvailableAt: stamps(value.updates), coverage: value.updates.length === 0 ? "empty" : "complete" }
  })
}

export function readControlFile(root: string, name: string): { ok: true; value: unknown } | { ok: false; coverage: Coverage; reason: string } {
  const loaded = readJson(root, "control", "clock", name)
  if (loaded.kind === "missing") return { ok: false, coverage: "unavailable", reason: name + " is unavailable" }
  if (loaded.kind === "failed") return { ok: false, coverage: "failed", reason: loaded.reason }
  return { ok: true, value: loaded.value }
}

function unread(context: AdapterContext, source: SourceName, operation: string, reason: string): AdapterResponse {
  return {
    source,
    workspaceId: context.workspaceId,
    agencyScope: context.agencyId,
    operation,
    snapshotId: snapshotId(),
    recordIds: [],
    provenance: [],
    evidenceAvailableAt: [],
    retrievedAt: new Date().toISOString(),
    coverage: "failed",
    validationFailures: [reason],
    excludedCount: 0,
    missing: [],
    records: {},
  }
}

function readPrimary(root: string, context: AdapterContext, source: SourceName, operation: string, file: string, normalize: (value: unknown) => { records: Record<string, unknown>; recordIds: string[]; evidenceAvailableAt: string[]; coverage: Coverage; excludedCount?: number } | null): AdapterResponse {
  const loaded = readJson(root, source, operation, file)
  const response = unread(context, source, operation, "")
  response.validationFailures = []
  if (loaded.kind === "missing") {
    response.coverage = "unavailable"
    response.missing = [file]
    return response
  }
  if (loaded.kind === "failed") {
    response.coverage = "failed"
    response.validationFailures = [loaded.reason]
    return response
  }
  const normalized = normalize(loaded.value)
  if (!normalized) {
    response.coverage = "failed"
    response.validationFailures = [file + " is malformed"]
    return response
  }
  response.records = normalized.records
  response.recordIds = normalized.recordIds
  response.evidenceAvailableAt = normalized.evidenceAvailableAt
  response.coverage = normalized.coverage
  response.excludedCount = normalized.excludedCount || 0
  response.provenance = [file]
  return response
}

function readJson(root: string, source: string, operation: string, name: string): { kind: "ok"; value: unknown } | { kind: "missing" } | { kind: "failed"; reason: string } {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(name)) return { kind: "failed", reason: "source file is not allowlisted" }
  const base = path.resolve(root)
  if (!fs.existsSync(base) || fs.lstatSync(base).isSymbolicLink()) return { kind: "failed", reason: "source root escapes the dataset" }
  const full = path.resolve(base, name)
  const relative = path.relative(base, full)
  if (relative !== name || relative.startsWith("..") || path.isAbsolute(relative)) return { kind: "failed", reason: "source path escapes the dataset" }
  log.push({ source, operation, file: name })
  if (!fs.existsSync(full)) return { kind: "missing" }
  if (fs.lstatSync(full).isSymbolicLink()) return { kind: "failed", reason: "symlink is not allowed" }
  const realBase = fs.realpathSync(base)
  const realFile = fs.realpathSync(full)
  const contained = path.relative(realBase, realFile)
  if (contained.startsWith("..") || path.isAbsolute(contained)) return { kind: "failed", reason: "source path escapes the dataset" }
  try {
    const value = JSON.parse(fs.readFileSync(full, "utf8")) as unknown
    tripwire(value)
    return { kind: "ok", value }
  } catch (error) {
    return { kind: "failed", reason: error instanceof Error ? error.message : "malformed JSON" }
  }
}

function normalizeCases(value: unknown, accountId: string): { records: Record<string, unknown>; recordIds: string[]; evidenceAvailableAt: string[]; coverage: Coverage; excludedCount: number } | null {
  if (!isRecord(value) || !Array.isArray(value.cases)) return null
  const kept = []
  let excludedCount = 0
  for (const row of value.cases) {
    if (!isRecord(row) || typeof row.caseId !== "string" || typeof row.accountId !== "string") return null
    if (row.accountId === accountId) kept.push(row)
    else excludedCount += 1
  }
  const declared = declaredCoverage(value.retrievalScope)
  const coverage: Coverage = kept.length === 0 ? "empty" : declared === "complete" ? "complete" : declared
  return { records: { "cases.json": { ...value, cases: kept } }, recordIds: kept.map((row) => row.caseId as string), evidenceAvailableAt: stamps(kept), coverage, excludedCount }
}

function normalizeIssues(value: unknown, accountId: string): { records: Record<string, unknown>; recordIds: string[]; evidenceAvailableAt: string[]; coverage: Coverage; excludedCount: number } | null {
  if (!isRecord(value) || !Array.isArray(value.issues)) return null
  const kept = []
  let excludedCount = 0
  for (const row of value.issues) {
    if (!isRecord(row) || typeof row.issueId !== "string" || typeof row.accountId !== "string") return null
    if (row.accountId === accountId) kept.push(row)
    else excludedCount += 1
  }
  const declared = declaredCoverage(value.retrievalScope)
  const coverage: Coverage = kept.length === 0 ? "empty" : declared === "complete" ? "complete" : declared
  return { records: { "jira.json": { ...value, issues: kept } }, recordIds: kept.map((row) => row.issueId as string), evidenceAvailableAt: stamps(kept), coverage, excludedCount }
}

function filterRelated(name: string, value: unknown, kept: Set<string>): { value: unknown; excludedCount: number; stamps: string[] } {
  if (!isRecord(value)) return { value, excludedCount: 0, stamps: [] }
  const key = name === "tags.json" ? "tags" : name === "duplicates.json" ? "relationships" : name === "status.json" ? "updates" : name === "contributions.json" ? "contributions" : "records"
  const rows = value[key]
  if (!Array.isArray(rows)) return { value, excludedCount: 0, stamps: [] }
  const next = []
  let excludedCount = 0
  for (const row of rows) {
    if (!isRecord(row)) {
      next.push(row)
      continue
    }
    const ids = [row.targetId, row.leftId, row.rightId, row.sourceId].filter((item) => typeof item === "string") as string[]
    const foreign = ids.some((id) => !kept.has(id) && !id.startsWith("msg-"))
    if (foreign && ids.length > 0 && name !== "history.json") {
      excludedCount += 1
      continue
    }
    next.push(row)
  }
  return { value: { ...value, [key]: next }, excludedCount, stamps: stamps(next) }
}

function declaredCoverage(value: unknown): Coverage {
  if (value === "complete" || value === "partial" || value === "unknown" || value === "empty" || value === "unavailable" || value === "failed") return value
  return "unknown"
}

function stamps(rows: unknown): string[] {
  if (!Array.isArray(rows)) return []
  const found = []
  for (const row of rows) {
    if (isRecord(row) && typeof row.evidenceAvailableAt === "string") found.push(row.evidenceAvailableAt)
  }
  return found
}

function snapshotId(): string {
  return "snap-" + randomBytes(8).toString("hex")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}
