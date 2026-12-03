import { randomBytes } from "crypto"
import * as fs from "fs"
import * as path from "path"

export const PROVIDERS = ["slack", "salesforce", "jira", "intelligence"] as const
export type ProviderId = (typeof PROVIDERS)[number]
export type ProviderMode = "synthetic" | "live"
export type ConnectionState =
  | "not_configured"
  | "synthetic_available"
  | "authorization_required"
  | "authentication_required"
  | "configured_unverified"
  | "connected"
  | "retrieval_running"
  | "partial"
  | "stale"
  | "failed"
  | "disabled"
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "paused"
export type RetrievalOutcome =
  | ""
  | "found"
  | "not_found"
  | "access_denied"
  | "authentication_expired"
  | "timed_out"
  | "partial"
  | "invalid"
  | "unknown"

export interface ProviderCard {
  providerId: ProviderId
  label: string
  mode: ProviderMode
  method: string
  connectionState: ConnectionState
  authorizationStatus: "unresolved" | "reported_approved" | "verified_approved" | "denied" | "restricted"
  authenticationStatus: "not_applicable" | "required" | "verified"
  paused: boolean
  lastAttemptAt: string
  lastSuccessAt: string
  freshness: "current" | "stale" | "unknown"
  blocker: string
  interventionRequired: boolean
  runtime: "standalone"
  cursorBound: false
  mcpClient: "not_registered"
}

export interface NormalizedEvidence {
  evidenceId: string
  providerId: ProviderId
  sourceId: string
  workspaceId: string
  agencyId: string
  accountId: string
  reference: string
  text: string
  sourceAt: string
  retrievedAt: string
  availableAt: string
  snapshotId: string
  scope: string
  coverage: "complete" | "partial" | "unavailable"
  validation: "source" | "derived"
  duplicate: boolean
  untrusted: true
}

export interface IntegrationJob {
  jobId: string
  providerId: ProviderId
  workspaceId: string
  agencyId: string
  accountId: string
  requestId: string
  status: JobStatus
  attempt: number
  maxAttempts: number
  outcome: RetrievalOutcome
  error: string
  createdAt: string
  nextAttemptAt: string
  partial: boolean
  simulate: "" | "authentication_expired" | "rate_limit"
  evidenceIds: string[]
  identityConfirmed: boolean
}

export interface Intervention {
  interventionId: string
  providerId: ProviderId | "workspace"
  workspaceId: string
  reason: string
  blocker: string
  evidenceIds: string[]
  role: string
  minimumAction: string
  status: "open" | "resolved"
  continues: string
  resumes: string
  fingerprint: string
}

interface IntegrationStore {
  schema: "sentinel.integration.v0.3"
  providers: ProviderCard[]
  jobs: IntegrationJob[]
  interventions: Intervention[]
  evidence: NormalizedEvidence[]
  checkpoints: { providerId: ProviderId; cursor: string }[]
}

export interface SyncRequest {
  providerId: ProviderId
  workspaceId: string
  agencyId: string
  identityConfirmed: boolean
  requestId: string
  partial?: boolean
  asOf: string
  simulate?: "" | "authentication_expired" | "rate_limit"
}

const REQUEST_PATTERN = /^req-[a-f0-9]{16,32}$/
const WORKSPACE_PATTERN = /^ws-[a-f0-9]{16}$/
const AGENCY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
const FRESH_MS = 60 * 60 * 1000
const CHANNEL_PREFIX = "escalation-"

interface SyntheticSlack {
  sourceId: string
  channel: string
  text: string
  agencyId: string
  ambiguous: boolean
  sourceAt: string
}
interface SyntheticCase {
  sourceId: string
  accountId: string
  agencyId: string
  status: string
  subject: string
  sourceAt: string
}
interface SyntheticIssue {
  sourceId: string
  agencyId: string
  status: string
  summary: string
  resolution: string
  sourceAt: string
}
interface SyntheticCatalog {
  accounts: Record<string, string>
  slack: SyntheticSlack[]
  cases: SyntheticCase[]
  issues: SyntheticIssue[]
}

let catalogCache: SyntheticCatalog | null = null

function catalog(): SyntheticCatalog {
  if (catalogCache) return catalogCache
  const file = path.resolve(__dirname, "..", "fixtures", "synthetic-providers.json")
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as SyntheticCatalog
  if (!parsed || !parsed.accounts || !Array.isArray(parsed.slack) || !Array.isArray(parsed.cases) || !Array.isArray(parsed.issues)) {
    throw new Error("synthetic catalog is invalid")
  }
  catalogCache = parsed
  return parsed
}

function id(prefix: string): string {
  return prefix + randomBytes(8).toString("hex")
}

function card(providerId: ProviderId, label: string): ProviderCard {
  return {
    providerId,
    label,
    mode: "synthetic",
    method: "local synthetic catalog",
    connectionState: "synthetic_available",
    authorizationStatus: "unresolved",
    authenticationStatus: "not_applicable",
    paused: false,
    lastAttemptAt: "",
    lastSuccessAt: "",
    freshness: "unknown",
    blocker: "",
    interventionRequired: false,
    runtime: "standalone",
    cursorBound: false,
    mcpClient: "not_registered",
  }
}

function emptyStore(): IntegrationStore {
  return {
    schema: "sentinel.integration.v0.3",
    providers: [
      card("slack", "Slack"),
      card("salesforce", "Salesforce"),
      card("jira", "Jira"),
      card("intelligence", "Intelligence"),
    ],
    jobs: [],
    interventions: [],
    evidence: [],
    checkpoints: [],
  }
}

function stateFile(root: string): string {
  const base = path.resolve(root)
  const file = path.resolve(base, "_sentinel", "integration.json")
  const relative = path.relative(base, file)
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("integration state escapes the workspace root")
  return file
}

function load(root: string): IntegrationStore {
  const file = stateFile(root)
  if (!fs.existsSync(file)) return emptyStore()
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as IntegrationStore
  if (!parsed || parsed.schema !== "sentinel.integration.v0.3" || !Array.isArray(parsed.providers)) throw new Error("integration state is invalid")
  return parsed
}

function save(root: string, store: IntegrationStore): void {
  const file = stateFile(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n")
  fs.renameSync(tmp, file)
}

function provider(store: IntegrationStore, providerId: ProviderId): ProviderCard {
  const found = store.providers.filter((item) => item.providerId === providerId)[0]
  if (!found) throw new Error("provider is not available")
  return found
}

function addMs(stamp: string, ms: number): string {
  const parsed = Date.parse(stamp)
  if (Number.isNaN(parsed)) throw new Error("job clock is invalid")
  return new Date(parsed + ms).toISOString()
}

function backoff(attempt: number): number {
  return Math.min(60000, 1000 * 2 ** Math.max(0, attempt - 1))
}

function openIntervention(store: IntegrationStore, input: Omit<Intervention, "interventionId" | "status" | "fingerprint"> & { fingerprint: string }): Intervention {
  const existing = store.interventions.filter((item) => item.fingerprint === input.fingerprint && item.status === "open")[0]
  if (existing) return existing
  const created: Intervention = { ...input, interventionId: id("int-"), status: "open" }
  store.interventions.push(created)
  return created
}

function evidenceOf(job: IntegrationJob, sourceId: string, text: string, sourceAt: string, coverage: NormalizedEvidence["coverage"], duplicate: boolean): NormalizedEvidence {
  return {
    evidenceId: id("ev-"),
    providerId: job.providerId,
    sourceId,
    workspaceId: job.workspaceId,
    agencyId: job.agencyId,
    accountId: job.accountId,
    reference: job.providerId + ":" + sourceId,
    text,
    sourceAt,
    retrievedAt: job.createdAt,
    availableAt: sourceAt,
    snapshotId: "syn-" + job.jobId,
    scope: job.agencyId || "unconfirmed",
    coverage,
    validation: "source",
    duplicate,
    untrusted: true,
  }
}

function remember(store: IntegrationStore, row: NormalizedEvidence, job: IntegrationJob): void {
  store.evidence.push(row)
  job.evidenceIds.push(row.evidenceId)
}

function finish(job: IntegrationJob, cardState: ProviderCard, outcome: RetrievalOutcome, error: string, asOf: string): void {
  job.outcome = outcome
  job.error = error
  job.status = outcome === "found" || outcome === "partial" || outcome === "not_found" ? "succeeded" : "failed"
  cardState.lastAttemptAt = asOf
  if (job.status === "succeeded") {
    cardState.lastSuccessAt = asOf
    cardState.freshness = "current"
    cardState.connectionState = outcome === "partial" ? "partial" : "synthetic_available"
    cardState.blocker = outcome === "partial" ? "Synthetic retrieval omitted part of the catalog." : ""
  } else {
    cardState.connectionState = "failed"
    cardState.blocker = error
  }
}

function runSlack(store: IntegrationStore, job: IntegrationJob, asOf: string): void {
  const seen = new Set(store.evidence.filter((item) => item.providerId === "slack" && item.workspaceId === job.workspaceId).map((item) => item.sourceId))
  const allowed = catalog().slack.filter((item) => item.channel.startsWith(CHANNEL_PREFIX))
  let stored = 0
  for (const item of allowed) {
    const duplicate = seen.has(item.sourceId)
    seen.add(item.sourceId)
    const row = evidenceOf(job, item.sourceId, item.text, item.sourceAt, "complete", duplicate)
    remember(store, row, job)
    if (!duplicate) stored += 1
    if (item.ambiguous && !duplicate) {
      openIntervention(store, {
        providerId: "slack",
        workspaceId: job.workspaceId,
        reason: "ambiguous agency identity",
        blocker: "The synthetic conversation names more than one agency and does not confirm an account.",
        evidenceIds: [row.evidenceId],
        role: "technical_support",
        minimumAction: "Confirm the fictional agency before agency-scoped retrieval.",
        continues: "Preliminary Slack evidence stays available. Urgent handoff is not delayed by this confirmation.",
        resumes: "Salesforce and Jira retrieval for the confirmed account.",
        fingerprint: job.workspaceId + ":ambiguous:" + item.sourceId,
      })
    }
  }
  const checkpoint = store.checkpoints.filter((item) => item.providerId === "slack")[0]
  const cursor = allowed[allowed.length - 1] ? allowed[allowed.length - 1].sourceAt : ""
  if (checkpoint) checkpoint.cursor = cursor
  else store.checkpoints.push({ providerId: "slack", cursor })
  finish(job, provider(store, "slack"), stored > 0 ? "found" : "not_found", "", asOf)
}

function scoped(job: IntegrationJob, store: IntegrationStore, asOf: string): boolean {
  const cardState = provider(store, job.providerId)
  if (!job.identityConfirmed) {
    finish(job, cardState, "access_denied", "agency identity is unconfirmed", asOf)
    cardState.interventionRequired = true
    openIntervention(store, {
      providerId: job.providerId,
      workspaceId: job.workspaceId,
      reason: "agency identity is unconfirmed",
      blocker: "Agency-scoped retrieval waits for identity confirmation.",
      evidenceIds: [],
      role: "technical_support",
      minimumAction: "Confirm the fictional agency identity in the workspace.",
      continues: "Slack preliminary evidence and other providers that do not need this account.",
      resumes: "Account-scoped retrieval after confirmation.",
      fingerprint: job.workspaceId + ":identity:" + job.providerId,
    })
    return false
  }
  const expected = catalog().accounts[job.agencyId] || ""
  if (!expected || job.accountId !== expected) {
    finish(job, cardState, "access_denied", "account is outside this workspace", asOf)
    return false
  }
  return true
}

function runSalesforce(store: IntegrationStore, job: IntegrationJob, asOf: string): void {
  if (!scoped(job, store, asOf)) return
  const rows = catalog().cases.filter((item) => item.accountId === job.accountId && item.agencyId === job.agencyId)
  if (rows.length === 0) {
    finish(job, provider(store, "salesforce"), "not_found", "", asOf)
    return
  }
  const coverage = job.partial ? "partial" : "complete"
  for (const item of rows) {
    const text = job.partial ? item.subject : item.subject + " status " + item.status
    remember(store, evidenceOf(job, item.sourceId, text, item.sourceAt, coverage, false), job)
  }
  finish(job, provider(store, "salesforce"), job.partial ? "partial" : "found", "", asOf)
}

function runJira(store: IntegrationStore, job: IntegrationJob, asOf: string): void {
  if (!scoped(job, store, asOf)) return
  const rows = catalog().issues.filter((item) => item.agencyId === job.agencyId)
  if (rows.length === 0) {
    finish(job, provider(store, "jira"), "not_found", "", asOf)
    return
  }
  for (const item of rows) {
    const text = item.summary + " status " + item.status + " resolution " + (item.resolution || "none")
    remember(store, evidenceOf(job, item.sourceId, text, item.sourceAt, "complete", false), job)
  }
  finish(job, provider(store, "jira"), "found", "", asOf)
}

function runIntelligence(store: IntegrationStore, job: IntegrationJob, asOf: string): void {
  const cited = store.evidence.filter((item) => item.workspaceId === job.workspaceId && item.validation === "source")
  const proposal = proposeFromEvidence(cited.map((item) => ({ evidenceId: item.evidenceId, text: item.text })))
  const text = proposal.recommendations.map((item) => item.text + " evidence " + item.evidenceIds.join(",")).join(" ")
  remember(store, { ...evidenceOf(job, "proposal-" + job.jobId, text || "No recommendation.", asOf, "complete", false), validation: "derived" }, job)
  finish(job, provider(store, "intelligence"), "found", "", asOf)
}

function execute(store: IntegrationStore, job: IntegrationJob, asOf: string): void {
  if (job.status === "cancelled" || job.status === "paused") return
  const cardState = provider(store, job.providerId)
  if (cardState.mode === "live" || cardState.connectionState === "disabled") {
    finish(job, cardState, "access_denied", cardState.mode === "live" ? "live provider is disabled" : "provider is disabled", asOf)
    cardState.connectionState = "disabled"
    return
  }
  if (cardState.paused) {
    job.status = "paused"
    job.outcome = "authentication_expired"
    job.error = "provider is paused after an authentication failure"
    return
  }
  job.attempt += 1
  job.status = "running"
  cardState.connectionState = "retrieval_running"
  if (job.simulate === "authentication_expired") {
    cardState.paused = true
    cardState.connectionState = "authentication_required"
    cardState.authenticationStatus = "required"
    cardState.interventionRequired = true
    job.status = "failed"
    job.outcome = "authentication_expired"
    job.error = "authentication expired"
    job.nextAttemptAt = ""
    openIntervention(store, {
      providerId: job.providerId,
      workspaceId: job.workspaceId,
      reason: "authentication expired",
      blocker: "The provider paused. Authentication failures are not retried.",
      evidenceIds: [],
      role: "",
      minimumAction: "Reconnect through an approved authentication workflow. Do not paste a token.",
      continues: "Other providers keep their current evidence.",
      resumes: "Retrieval for this provider after reconnection.",
      fingerprint: job.providerId + ":authentication",
    })
    return
  }
  if (job.simulate === "rate_limit" && job.attempt < job.maxAttempts) {
    job.status = "queued"
    job.outcome = "unknown"
    job.error = "rate limit"
    job.nextAttemptAt = addMs(asOf, backoff(job.attempt))
    cardState.connectionState = "failed"
    cardState.blocker = "rate limit"
    return
  }
  if (job.providerId === "slack") runSlack(store, job, asOf)
  else if (job.providerId === "salesforce") runSalesforce(store, job, asOf)
  else if (job.providerId === "jira") runJira(store, job, asOf)
  else runIntelligence(store, job, asOf)
}

export function integrationView(root: string, asOf: string): { providers: ProviderCard[]; jobs: IntegrationJob[]; interventions: Intervention[] } {
  const store = load(root)
  for (const item of store.providers) {
    if (item.lastSuccessAt && Date.parse(asOf) - Date.parse(item.lastSuccessAt) > FRESH_MS) item.freshness = "stale"
    if (item.freshness === "stale" && item.connectionState === "synthetic_available") item.connectionState = "stale"
  }
  return { providers: store.providers, jobs: store.jobs, interventions: store.interventions.filter((item) => item.status === "open") }
}

export function configureProvider(root: string, providerId: ProviderId, mode: ProviderMode): { ok: boolean; errors: string[]; provider: ProviderCard | null } {
  if (PROVIDERS.indexOf(providerId) === -1) return { ok: false, errors: ["provider is not available"], provider: null }
  if (mode !== "synthetic" && mode !== "live") return { ok: false, errors: ["provider mode is invalid"], provider: null }
  const store = load(root)
  const cardState = provider(store, providerId)
  if (mode === "live") {
    cardState.mode = "synthetic"
    cardState.connectionState = "disabled"
    cardState.authorizationStatus = "unresolved"
    cardState.blocker = "Live retrieval stays disabled until access and data handling are confirmed."
    cardState.interventionRequired = true
    save(root, store)
    return { ok: false, errors: ["live provider is disabled"], provider: cardState }
  }
  cardState.mode = "synthetic"
  cardState.connectionState = "synthetic_available"
  cardState.paused = false
  cardState.blocker = ""
  cardState.method = "local synthetic catalog"
  save(root, store)
  return { ok: true, errors: [], provider: cardState }
}

export function disableProvider(root: string, providerId: ProviderId): { ok: boolean; errors: string[] } {
  if (PROVIDERS.indexOf(providerId) === -1) return { ok: false, errors: ["provider is not available"] }
  const store = load(root)
  const cardState = provider(store, providerId)
  cardState.connectionState = "disabled"
  cardState.paused = true
  cardState.blocker = "Provider disabled."
  save(root, store)
  return { ok: true, errors: [] }
}

export function enqueueSync(root: string, request: SyncRequest): { ok: boolean; errors: string[]; job: IntegrationJob | null } {
  if (PROVIDERS.indexOf(request.providerId) === -1) return { ok: false, errors: ["provider is not available"], job: null }
  if (!WORKSPACE_PATTERN.test(request.workspaceId)) return { ok: false, errors: ["workspace id is invalid"], job: null }
  if (!AGENCY_PATTERN.test(request.agencyId)) return { ok: false, errors: ["agency id is invalid"], job: null }
  if (!REQUEST_PATTERN.test(request.requestId)) return { ok: false, errors: ["request id is invalid"], job: null }
  const store = load(root)
  const existing = store.jobs.filter((item) => item.requestId === request.requestId)[0]
  if (existing) return { ok: true, errors: [], job: existing }
  const cardState = provider(store, request.providerId)
  if (cardState.connectionState === "disabled" || cardState.mode === "live") {
    return { ok: false, errors: [cardState.mode === "live" ? "live provider is disabled" : "provider is disabled"], job: null }
  }
  const job: IntegrationJob = {
    jobId: id("job-"),
    providerId: request.providerId,
    workspaceId: request.workspaceId,
    agencyId: request.agencyId,
    accountId: catalog().accounts[request.agencyId] || "",
    requestId: request.requestId,
    status: "queued",
    attempt: 0,
    maxAttempts: 3,
    outcome: "",
    error: "",
    createdAt: request.asOf,
    nextAttemptAt: request.asOf,
    partial: request.partial === true,
    simulate: request.simulate || "",
    evidenceIds: [],
    identityConfirmed: request.identityConfirmed === true,
  }
  store.jobs.push(job)
  save(root, store)
  return { ok: true, errors: [], job }
}

export function recordMcpEvidence(root: string, input: {
  providerId: ProviderId
  workspaceId: string
  agencyId: string
  identityConfirmed: boolean
  requestId: string
  asOf: string
  rows: { sourceId: string; agencyId: string; text: string; sourceAt: string }[]
}): { ok: boolean; errors: string[]; stored: number } {
  if (PROVIDERS.indexOf(input.providerId) === -1) return { ok: false, errors: ["provider is not available"], stored: 0 }
  if (!WORKSPACE_PATTERN.test(input.workspaceId)) return { ok: false, errors: ["workspace id is invalid"], stored: 0 }
  if (!AGENCY_PATTERN.test(input.agencyId)) return { ok: false, errors: ["agency id is invalid"], stored: 0 }
  if (!REQUEST_PATTERN.test(input.requestId)) return { ok: false, errors: ["request id is invalid"], stored: 0 }
  if ((input.providerId === "salesforce" || input.providerId === "jira") && input.identityConfirmed !== true) {
    return { ok: false, errors: ["agency identity is unconfirmed"], stored: 0 }
  }
  const store = load(root)
  const seen = new Set(store.evidence.filter((item) => item.providerId === input.providerId && item.workspaceId === input.workspaceId).map((item) => item.sourceId))
  let stored = 0
  for (const row of input.rows) {
    if (row.agencyId !== input.agencyId) continue
    if (!/^[A-Za-z0-9._:-]{1,80}$/.test(row.sourceId)) continue
    if (typeof row.text !== "string" || row.text.length === 0 || row.text.length > 2000) continue
    const duplicate = seen.has(row.sourceId)
    seen.add(row.sourceId)
    const evidence: NormalizedEvidence = {
      evidenceId: id("ev-"),
      providerId: input.providerId,
      sourceId: row.sourceId,
      workspaceId: input.workspaceId,
      agencyId: input.agencyId,
      accountId: catalog().accounts[input.agencyId] || "",
      reference: "mcp:" + input.providerId + ":" + row.sourceId,
      text: row.text,
      sourceAt: row.sourceAt,
      retrievedAt: input.asOf,
      availableAt: row.sourceAt,
      snapshotId: "mcp-loopback-" + input.requestId,
      scope: input.agencyId,
      coverage: "complete",
      validation: "source",
      duplicate,
      untrusted: true,
    }
    store.evidence.push(evidence)
    if (!duplicate) stored += 1
  }
  save(root, store)
  return { ok: true, errors: [], stored }
}

export function runDueJobs(root: string, asOf: string): IntegrationJob[] {
  const file = stateFile(root)
  if (!fs.existsSync(file)) return []
  const store = load(root)
  const ran: IntegrationJob[] = []
  for (const job of store.jobs) {
    if (job.status !== "queued") continue
    if (job.nextAttemptAt && Date.parse(job.nextAttemptAt) > Date.parse(asOf)) continue
    execute(store, job, asOf)
    ran.push(job)
  }
  if (ran.length) save(root, store)
  return ran
}

export function cancelJob(root: string, jobId: string): { ok: boolean; errors: string[] } {
  if (!/^job-[a-f0-9]{16}$/.test(jobId)) return { ok: false, errors: ["job id is invalid"] }
  const store = load(root)
  const job = store.jobs.filter((item) => item.jobId === jobId)[0]
  if (!job) return { ok: false, errors: ["job is missing"] }
  if (job.status === "succeeded" || job.status === "failed") return { ok: false, errors: ["job is already finished"] }
  job.status = "cancelled"
  job.error = "cancelled"
  save(root, store)
  return { ok: true, errors: [] }
}

export function correlateEvidence(rows: NormalizedEvidence[]): { from: string; to: string; kind: string }[] {
  const bySource = new Map(rows.filter((item) => !item.duplicate).map((item) => [item.sourceId, item]))
  const links: { from: string; to: string; kind: string }[] = []
  for (const item of rows) {
    if (item.providerId !== "slack" || item.duplicate) continue
    const refs = item.text.match(/\b(?:SF|JIRA)-[A-Z0-9-]+\b/g) || []
    for (const ref of refs) {
      const target = bySource.get(ref)
      if (!target || target.workspaceId !== item.workspaceId) continue
      if (target.agencyId && item.agencyId && target.agencyId !== item.agencyId) continue
      links.push({ from: item.evidenceId, to: target.evidenceId, kind: target.providerId })
    }
  }
  return links
}

export function proposeFromEvidence(rows: { evidenceId: string; text: string }[]): { recommendations: { text: string; evidenceIds: string[] }[]; closure: null; standing: null; score: null } {
  const recommendations = []
  for (const row of rows) {
    if (/\bSF-[A-Z0-9-]+\b/.test(row.text) || /\bJIRA-[A-Z0-9-]+\b/.test(row.text)) {
      recommendations.push({ text: "Review the referenced source record. This is a proposal, not a decision.", evidenceIds: [row.evidenceId] })
    }
  }
  return { recommendations, closure: null, standing: null, score: null }
}

export function governanceFromEvidence(_text: string): null {
  return null
}
