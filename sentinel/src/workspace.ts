import { randomBytes } from "crypto"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { run, type RunResult } from "./engine"
import { tripwire } from "./text"

export const WORKSPACE_SCHEMA = "sentinel.workspace.v0.2.p1"

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/
const EVENT_PATTERN = /^evt-[a-f0-9]{16}$/
const REVISION_PATTERN = /^rev-[1-9][0-9]{0,8}$/
const FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/
const FORBIDDEN_KEYS = ["score", "rank", "healthIndex", "healthindex", "inactivity", "employeeScore", "employeescore"]
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/

export const AGENCIES = loadAgencies()

function loadAgencies(): { agencyId: string; label: string }[] {
  const file = path.resolve(__dirname, "..", "agencies.json")
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error("agency catalog is invalid")
  return parsed.map((item) => {
    if (!isRecord(item) || typeof item.agencyId !== "string" || typeof item.label !== "string") {
      throw new Error("agency catalog is invalid")
    }
    if (!ID_PATTERN.test(item.agencyId) || item.label.length < 3 || item.label.length > 80) {
      throw new Error("agency catalog is invalid")
    }
    tripwire(item.label)
    return { agencyId: item.agencyId, label: item.label }
  })
}

export interface WorkspaceSaveResult {
  ok: boolean
  errors: string[]
  workspaceId: string
  agencyId: string
  fixtureId: string
  mode: string
  eventCount: number
  revision: string
}

export interface WorkspaceResumeResult extends RunResult {
  resumed: boolean
  recomputed: boolean
  workspaceId: string
  agencyId: string
  fixtureId: string
  mode: string
  revision: string
  reportSnapshots: number
}

export interface WorkspaceSummary {
  workspaceId: string
  agencyId: string
  fixtureId: string
  mode: string
  createdAt: string
  available: boolean
}

interface Cutoffs {
  initialAssessmentAsOf: string
  progressReportAsOf: string
  closureAssessmentAsOf: string
  finalReportAsOf: string
}

interface SnapshotEvent {
  eventId: string
  seq: number
  kind: "source_snapshot"
  fixtureId: string
  files: Record<string, unknown>
  absent: string[]
}

interface ReportEvent {
  eventId: string
  seq: number
  kind: "report_snapshot"
  derived: true
  authoritative: false
  runId: string
  cutoffs: Cutoffs
  files: Record<string, string>
}

interface ResumeEvent {
  eventId: string
  seq: number
  kind: "resume_recorded"
  runId: string
  derived: true
}

type JournalEvent = SnapshotEvent | ReportEvent | ResumeEvent

interface Journal {
  schema: string
  fictional: true
  recordClass: "local_fictional"
  archive: false
  gate: "open"
  workspaceId: string
  agencyId: string
  fixtureId: string
  mode: "scenario" | "coordination"
  createdAt: string
  revision: string
  events: JournalEvent[]
}

type Parsed =
  | { ok: true; journal: Journal }
  | { ok: false; kind: "missing" }
  | { ok: false; kind: "torn"; bytes: string }
  | { ok: false; kind: "invalid"; message: string }

export function defaultWorkspaceRoot(): string {
  return path.resolve(__dirname, "..", "workspaces")
}

export function saveSnapshot(root: string, workspaceId: string, fixtureDir: string, expectedRevision?: string): WorkspaceSaveResult {
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const packed = readFixtureFiles(fixtureDir)
      const manifest = packed.files["manifest.json"] as { fixtureId?: unknown }
      const fixtureId = typeof manifest.fixtureId === "string" ? manifest.fixtureId : id
      const journal = prepare(file, id, expectedRevision)
      if (journal.fixtureId === "unassigned") {
        journal.fixtureId = fixtureId
        journal.agencyId = agencyForFixture(fixtureId)
        journal.mode = "scenario"
      }
      pushEvent(journal, {
        kind: "source_snapshot",
        fixtureId,
        files: packed.files,
        absent: packed.absent,
      })
      const saved = commit(file, journal)
      return {
        ok: true,
        errors: [],
        workspaceId: id,
        agencyId: saved.agencyId,
        fixtureId: saved.fixtureId,
        mode: saved.mode,
        eventCount: saved.events.length,
        revision: saved.revision,
      }
    })
  } catch (error) {
    return { ok: false, errors: [messageOf(error)], workspaceId, agencyId: "", fixtureId: "", mode: "", eventCount: 0, revision: "" }
  }
}

export function saveNewSnapshot(root: string, fixtureDir: string): WorkspaceSaveResult {
  const id = allocateWorkspaceId(root)
  return saveSnapshot(root, id, fixtureDir)
}

export function createWorkspace(root: string, agencyId: string): WorkspaceResumeResult {
  const empty = rejected("", agencyId, "preliminary", "coordination")
  const agency = AGENCIES.filter((item) => item.agencyId === agencyId)[0]
  if (!agency) return { ...empty, errors: ["agency candidate is not allowed"] }
  try {
    const id = allocateWorkspaceId(root)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const built = preliminaryFiles(id, agency)
      const journal = blank(id)
      journal.agencyId = agency.agencyId
      journal.fixtureId = "preliminary"
      journal.mode = "coordination"
      pushEvent(journal, {
        kind: "source_snapshot",
        fixtureId: "preliminary",
        files: built.files,
        absent: [],
      })
      const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-create-"))
      const executed = executeSnapshot(journal, outRoot, id, "create-" + id)
      if (!executed.ok) return { ...empty, ...executed, workspaceId: id }
      const saved = commit(file, journal)
      return present(executed, saved, false)
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function resumeWorkspace(root: string, workspaceId: string, outRoot: string, runId?: string): WorkspaceResumeResult {
  const empty = rejected(workspaceId, "", "", "")
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const journal = loadExisting(file, id)
      const executed = executeSnapshot(journal, outRoot, id, runId || "resume-" + id)
      if (!executed.ok) return { ...empty, ...executed, workspaceId: id, resumed: true }
      pushEvent(journal, { kind: "resume_recorded", runId: executed.runId, derived: true })
      const saved = commit(file, journal)
      return present(executed, saved, true)
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function listWorkspaces(root: string): string[] {
  return listWorkspaceSummaries(root).map((item) => item.workspaceId)
}

export function listWorkspaceSummaries(root: string): WorkspaceSummary[] {
  const base = safeRoot(root)
  if (!fs.existsSync(base)) return []
  const rows: WorkspaceSummary[] = []
  for (const name of fs.readdirSync(base)) {
    if (!ID_PATTERN.test(name)) continue
    const dir = path.resolve(base, name)
    let listed: { isSymbolicLink(): boolean; isDirectory(): boolean }
    try {
      listed = fs.lstatSync(dir)
    } catch (error) {
      continue
    }
    if (listed.isSymbolicLink() || !listed.isDirectory()) continue
    const file = path.join(dir, "workspace.json")
    if (!fs.existsSync(file) && !fs.existsSync(file + ".bak")) continue
    const parsed = fs.existsSync(file) ? tryParse(file) : tryParse(file + ".bak")
    if (!parsed.ok) {
      rows.push({ workspaceId: name, agencyId: "", fixtureId: "", mode: "", createdAt: "", available: false })
      continue
    }
    rows.push({
      workspaceId: parsed.journal.workspaceId,
      agencyId: parsed.journal.agencyId,
      fixtureId: parsed.journal.fixtureId,
      mode: parsed.journal.mode,
      createdAt: parsed.journal.createdAt,
      available: true,
    })
  }
  return rows.sort((left, right) => left.workspaceId.localeCompare(right.workspaceId))
}

function present(result: RunResult, journal: Journal, resumed: boolean): WorkspaceResumeResult {
  return {
    ...result,
    resumed,
    recomputed: true,
    workspaceId: journal.workspaceId,
    agencyId: journal.agencyId,
    fixtureId: journal.fixtureId,
    mode: journal.mode,
    revision: journal.revision,
    reportSnapshots: journal.events.filter((event) => event.kind === "report_snapshot").length,
  }
}

function rejected(workspaceId: string, agencyId: string, fixtureId: string, mode: string): WorkspaceResumeResult {
  return {
    ok: false,
    errors: [],
    opened: [],
    outDir: "",
    runId: "",
    stoppingPoint: "rejected",
    unresolved: [],
    files: [],
    resumed: false,
    recomputed: false,
    workspaceId,
    agencyId,
    fixtureId,
    mode,
    revision: "",
    reportSnapshots: 0,
  }
}

function executeSnapshot(journal: Journal, outRoot: string, id: string, runId: string): RunResult {
  const snapshot = latestSnapshot(journal)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-workspace-"))
  materialize(dir, snapshot.files, snapshot.absent)
  const result = run({ fixtureDir: dir, outRoot, runId })
  if (!result.ok) return result
  pushEvent(journal, {
    kind: "report_snapshot",
    derived: true,
    authoritative: false,
    runId: result.runId,
    cutoffs: cutoffsOf(snapshot),
    files: historicalReports(result.outDir, result.files),
  })
  return result
}

function preliminaryFiles(workspaceId: string, agency: { agencyId: string; label: string }): { files: Record<string, unknown> } {
  const files: Record<string, unknown> = {
    "manifest.json": {
      manifestVersion: "0.1",
      fixtureId: "preliminary",
      fictional: true,
      description: "Preliminary coordination for a fictional agency candidate",
      files: {
        conversation: "conversation.json",
        identityCandidates: "identity.json",
        cases: "cases.json",
        jira: "jira.json",
        tags: "tags.json",
        duplicateRelationships: "duplicates.json",
        statusUpdates: "status.json",
        contributions: "contributions.json",
        sourceHistory: "history.json",
        simulationActs: "acts.json",
        clock: "clock.json",
        illustrationWindows: "windows.json",
      },
    },
    "conversation.json": {
      conversationId: "conv-" + workspaceId,
      referenceLabel: "fictional-candidate-" + workspaceId,
      messages: [{
        messageId: "msg-" + workspaceId,
        eventAt: "2026-11-02T08:00:00-05:00",
        evidenceAvailableAt: "2026-11-02T08:00:00-05:00",
        speakerRole: "account_executive",
        text: "Fictional agency candidate selected: " + agency.label + ". This selection is not identity confirmation.",
        operationalUrgency: "not_operational",
      }],
    },
    "identity.json": {
      lookupId: "lookup-" + workspaceId,
      queryLabel: agency.label,
      evidenceAvailableAt: "2026-11-02T08:00:00-05:00",
      candidates: [{
        candidateId: "cand-" + agency.agencyId,
        label: agency.label,
        provisionalAccountId: { state: "unknown" },
        relationship: { state: "unknown" },
      }],
    },
    "cases.json": { retrievalScope: { state: "unknown" }, cases: [] },
    "jira.json": { retrievalScope: { state: "unknown" }, issues: [] },
    "tags.json": { tags: [] },
    "duplicates.json": { relationships: [] },
    "status.json": { updates: [] },
    "contributions.json": { fictional: true, contributions: [] },
    "history.json": { records: [] },
    "acts.json": { acts: [] },
    "clock.json": {
      activatedAt: "2026-11-02T09:40:00-05:00",
      initialAssessmentAsOf: "2026-11-02T11:20:00-05:00",
      progressReportAsOf: "2026-11-06T17:00:00-05:00",
      closureAssessmentAsOf: "2026-11-20T17:00:00-05:00",
      finalReportAsOf: "2026-11-24T17:00:00-05:00",
      standingAsOf: "2026-11-25T17:00:00-05:00",
    },
    "windows.json": {
      windows: [{
        windowId: "illustration-1",
        label: "illustration",
        productionCountingConvention: { state: "unresolved", decisionId: "MG-7" },
        startExclusive: "2025-11-24T23:59:59-05:00",
        endInclusive: "2026-11-24T23:59:59-05:00",
        coverage: { state: "unknown" },
      }],
    },
  }
  rejectForbidden(files)
  tripwire(files)
  return { files }
}

function agencyForFixture(fixtureId: string): string {
  if (fixtureId === "npfa") return "npfa"
  if (fixtureId.indexOf("ecpd") === 0) return "ecpd"
  if (fixtureId === "ambiguous") return "ambiguous"
  return "unassigned"
}

function allocateWorkspaceId(root: string): string {
  const base = safeRoot(root)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const id = "ws-" + randomBytes(8).toString("hex")
    const dir = path.resolve(base, id)
    if (!fs.existsSync(dir)) return id
  }
  throw new Error("workspace id was not allocated")
}

function assertId(workspaceId: string): string {
  if (!ID_PATTERN.test(workspaceId) || workspaceId.indexOf("..") !== -1) {
    throw new Error("workspace id is not safe")
  }
  return workspaceId
}

function safeRoot(root: string): string {
  if (root.indexOf("\0") !== -1) throw new Error("workspace root is not authorized")
  const resolved = path.resolve(root)
  if (resolved === path.resolve("/")) throw new Error("workspace root is not authorized")
  return resolved
}

function workspaceFile(root: string, workspaceId: string): string {
  const base = safeRoot(root)
  const dir = path.resolve(base, workspaceId)
  const relative = path.relative(base, dir)
  if (relative !== workspaceId || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("workspace path escapes the workspace root")
  }
  assertContained(base, dir)
  return path.join(dir, "workspace.json")
}

function contained(base: string, dir: string): boolean {
  if (!fs.existsSync(dir)) return true
  if (fs.lstatSync(dir).isSymbolicLink()) return false
  const realBase = fs.realpathSync(base)
  const realDir = fs.realpathSync(dir)
  const relative = path.relative(realBase, realDir)
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
}

function assertContained(base: string, dir: string): void {
  if (!fs.existsSync(base)) return
  if (!contained(base, dir)) throw new Error("workspace path escapes the workspace root")
}

function readFixtureFiles(fixtureDir: string): { files: Record<string, unknown>; absent: string[] } {
  const root = path.resolve(fixtureDir)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error("fixture directory is missing")
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error("fixture path escapes the fixture directory")
  const manifest = readJsonInside(root, "manifest.json")
  if (!isRecord(manifest) || manifest.fictional !== true) throw new Error("fixture is not fictional")
  if (!isRecord(manifest.files)) throw new Error("manifest files missing")
  const files: Record<string, unknown> = { "manifest.json": manifest }
  const absent: string[] = []
  for (const key of Object.keys(manifest.files)) {
    const rel = manifest.files[key]
    if (typeof rel !== "string") throw new Error("manifest path is invalid")
    assertFileName(rel)
    const full = path.resolve(root, rel)
    if (path.relative(root, full) !== rel) throw new Error("fixture path escapes the fixture directory")
    if (!fs.existsSync(full)) {
      absent.push(rel)
      continue
    }
    files[rel] = readJsonInside(root, rel)
  }
  rejectForbidden(files)
  return { files, absent }
}

function assertFileName(rel: string): void {
  if (!FILE_PATTERN.test(rel) || rel.indexOf("..") !== -1 || path.isAbsolute(rel)) {
    throw new Error("fixture path escapes the fixture directory")
  }
}

function readJsonInside(root: string, rel: string): unknown {
  assertFileName(rel)
  const resolved = path.resolve(root, rel)
  const relative = path.relative(root, resolved)
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("fixture path escapes the fixture directory")
  if (fs.lstatSync(resolved).isSymbolicLink()) throw new Error("fixture path escapes the fixture directory")
  const rootReal = fs.realpathSync(root)
  const real = fs.realpathSync(resolved)
  const escaped = path.relative(rootReal, real)
  if (escaped.startsWith("..") || path.isAbsolute(escaped)) throw new Error("fixture path escapes the fixture directory")
  const parsed = JSON.parse(fs.readFileSync(resolved, "utf8")) as unknown
  tripwire(parsed)
  return parsed
}

function prepare(file: string, workspaceId: string, expectedRevision?: string): Journal {
  const journal = fs.existsSync(file) || fs.existsSync(file + ".bak") ? loadExisting(file, workspaceId) : blank(workspaceId)
  if (expectedRevision !== undefined && journal.revision !== expectedRevision) {
    throw new Error("revision conflict")
  }
  return journal
}

function loadExisting(file: string, workspaceId: string): Journal {
  const primary = tryParse(file)
  if (primary.ok) {
    if (primary.journal.workspaceId !== workspaceId) throw new Error("workspace id does not match the file")
    return primary.journal
  }
  if (primary.kind === "invalid") throw new Error(primary.message)
  if (primary.kind === "torn") quarantine(file, primary.bytes)
  const backup = tryParse(file + ".bak")
  if (backup.ok) {
    if (backup.journal.workspaceId !== workspaceId) throw new Error("workspace id does not match the file")
    if (!fs.existsSync(file)) durableWrite(file, fs.readFileSync(file + ".bak", "utf8"))
    return backup.journal
  }
  if (backup.kind === "invalid") throw new Error(backup.message)
  throw new Error("workspace cannot be recovered")
}

function tryParse(file: string): Parsed {
  if (!fs.existsSync(file)) return { ok: false, kind: "missing" }
  const bytes = fs.readFileSync(file, "utf8")
  try {
    return { ok: true, journal: parseJournal(bytes) }
  } catch (error) {
    if (error instanceof SyntaxError) return { ok: false, kind: "torn", bytes }
    if (error instanceof Error && error.message === "tripwire rejected a fixture value") throw error
    return { ok: false, kind: "invalid", message: messageOf(error) }
  }
}

function parseJournal(raw: string): Journal {
  const parsed = JSON.parse(raw) as unknown
  tripwire(parsed)
  rejectForbidden(parsed)
  if (!isRecord(parsed)) throw new Error("workspace is malformed")
  if (parsed.schema !== WORKSPACE_SCHEMA) throw new Error("workspace schema is invalid")
  if (parsed.fictional !== true) throw new Error("workspace is not fictional")
  if (parsed.recordClass !== "local_fictional") throw new Error("workspace record class is invalid")
  if (parsed.archive !== false) throw new Error("workspace is not an archive")
  if (parsed.gate !== "open") throw new Error("workspace gate is not open")
  if (typeof parsed.workspaceId !== "string") throw new Error("workspace id is missing")
  assertId(parsed.workspaceId)
  if (typeof parsed.agencyId !== "string" || !ID_PATTERN.test(parsed.agencyId)) throw new Error("workspace agency is invalid")
  if (typeof parsed.fixtureId !== "string" || !ID_PATTERN.test(parsed.fixtureId)) throw new Error("workspace fixture is invalid")
  if (parsed.mode !== "scenario" && parsed.mode !== "coordination") throw new Error("workspace mode is invalid")
  if (typeof parsed.createdAt !== "string" || !STAMP.test(parsed.createdAt)) throw new Error("workspace created time is invalid")
  if (typeof parsed.revision !== "string" || !REVISION_PATTERN.test(parsed.revision)) throw new Error("workspace revision is invalid")
  if (!Array.isArray(parsed.events)) throw new Error("workspace events are missing")
  const seen: string[] = []
  const events = parsed.events.map((event, index) => parseEvent(event, index + 1, seen))
  return {
    schema: WORKSPACE_SCHEMA,
    fictional: true,
    recordClass: "local_fictional",
    archive: false,
    gate: "open",
    workspaceId: parsed.workspaceId,
    agencyId: parsed.agencyId,
    fixtureId: parsed.fixtureId,
    mode: parsed.mode,
    createdAt: parsed.createdAt,
    revision: parsed.revision,
    events,
  }
}

function parseEvent(value: unknown, expectedSeq: number, seen: string[]): JournalEvent {
  if (!isRecord(value) || value.seq !== expectedSeq) throw new Error("workspace event sequence is invalid")
  if (typeof value.eventId !== "string" || !EVENT_PATTERN.test(value.eventId)) throw new Error("workspace event is invalid")
  if (seen.indexOf(value.eventId) !== -1) throw new Error("duplicate workspace event")
  seen.push(value.eventId)
  if (value.kind === "source_snapshot") {
    if (typeof value.fixtureId !== "string" || !isRecord(value.files) || !isRecord(value.files["manifest.json"]) || !Array.isArray(value.absent)) {
      throw new Error("workspace snapshot is invalid")
    }
    const absent = value.absent.map((item) => {
      if (typeof item !== "string") throw new Error("workspace snapshot is invalid")
      assertFileName(item)
      return item
    })
    rejectForbidden(value.files)
    return { eventId: value.eventId, seq: expectedSeq, kind: "source_snapshot", fixtureId: value.fixtureId, files: value.files, absent }
  }
  if (value.kind === "report_snapshot" && value.derived === true && value.authoritative === false && typeof value.runId === "string" && isRecord(value.cutoffs) && isRecord(value.files)) {
    return {
      eventId: value.eventId,
      seq: expectedSeq,
      kind: "report_snapshot",
      derived: true,
      authoritative: false,
      runId: value.runId,
      cutoffs: {
        initialAssessmentAsOf: stringField(value.cutoffs.initialAssessmentAsOf),
        progressReportAsOf: stringField(value.cutoffs.progressReportAsOf),
        closureAssessmentAsOf: stringField(value.cutoffs.closureAssessmentAsOf),
        finalReportAsOf: stringField(value.cutoffs.finalReportAsOf),
      },
      files: stringMap(value.files),
    }
  }
  if (value.kind === "resume_recorded" && value.derived === true && typeof value.runId === "string") {
    return { eventId: value.eventId, seq: expectedSeq, kind: "resume_recorded", runId: value.runId, derived: true }
  }
  throw new Error("workspace event is invalid")
}

function latestSnapshot(journal: Journal): SnapshotEvent {
  let snapshot: SnapshotEvent | null = null
  for (const event of journal.events) {
    if (event.kind === "source_snapshot") snapshot = event
  }
  if (!snapshot) throw new Error("workspace has no source snapshot")
  return snapshot
}

function cutoffsOf(snapshot: SnapshotEvent): Cutoffs {
  const clock = snapshot.files["clock.json"]
  if (!isRecord(clock)) throw new Error("workspace snapshot is invalid")
  return {
    initialAssessmentAsOf: stringField(clock.initialAssessmentAsOf),
    progressReportAsOf: stringField(clock.progressReportAsOf),
    closureAssessmentAsOf: stringField(clock.closureAssessmentAsOf),
    finalReportAsOf: stringField(clock.finalReportAsOf),
  }
}

function historicalReports(outDir: string, names: string[]): Record<string, string> {
  const files: Record<string, string> = {}
  for (const name of names) {
    if (!name.endsWith(".md")) continue
    const full = path.resolve(outDir, name)
    if (path.relative(outDir, full) !== name) continue
    files[name] = fs.readFileSync(full, "utf8")
  }
  return files
}

function materialize(dir: string, files: Record<string, unknown>, absent: string[]): void {
  fs.mkdirSync(dir, { recursive: true })
  for (const name of absent) {
    const full = path.resolve(dir, name)
    if (fs.existsSync(full)) fs.rmSync(full, { recursive: true, force: true })
  }
  for (const name of Object.keys(files)) {
    if (!FILE_PATTERN.test(name)) throw new Error("workspace snapshot path is invalid")
    const full = path.resolve(dir, name)
    const relative = path.relative(dir, full)
    if (relative !== name || relative.startsWith("..")) throw new Error("workspace snapshot path is invalid")
    fs.writeFileSync(full, JSON.stringify(files[name], null, 2) + "\n")
  }
}

function blank(workspaceId: string): Journal {
  return {
    schema: WORKSPACE_SCHEMA,
    fictional: true,
    recordClass: "local_fictional",
    archive: false,
    gate: "open",
    workspaceId,
    agencyId: "unassigned",
    fixtureId: "unassigned",
    mode: "scenario",
    createdAt: new Date().toISOString(),
    revision: "rev-1",
    events: [],
  }
}

function pushEvent(journal: Journal, event: Omit<SnapshotEvent, "eventId" | "seq"> | Omit<ReportEvent, "eventId" | "seq"> | Omit<ResumeEvent, "eventId" | "seq">): void {
  const eventId = freshEventId(journal)
  const seq = journal.events.length + 1
  journal.events.push({ ...event, eventId, seq } as JournalEvent)
  const ids = journal.events.map((item) => item.eventId)
  if (new Set(ids).size !== ids.length) throw new Error("duplicate workspace event")
}

function freshEventId(journal: Journal): string {
  const used = new Set(journal.events.map((event) => event.eventId))
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const eventId = "evt-" + randomBytes(8).toString("hex")
    if (!used.has(eventId)) return eventId
  }
  throw new Error("workspace event was not allocated")
}

function commit(file: string, journal: Journal): Journal {
  rejectForbidden(journal)
  const ids = journal.events.map((event) => event.eventId)
  if (new Set(ids).size !== ids.length) throw new Error("duplicate workspace event")
  journal.revision = bump(journal.revision)
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  assertContained(path.dirname(dir), dir)
  const body = JSON.stringify(journal, null, 2) + "\n"
  durableWrite(file, body)
  durableWrite(file + ".bak", body)
  return journal
}

function bump(revision: string): string {
  const current = REVISION_PATTERN.test(revision) ? Number(revision.slice(4)) : 0
  return "rev-" + String(current + 1)
}

function durableWrite(file: string, data: string): void {
  const tmp = file + ".tmp"
  const fd = fs.openSync(tmp, "w")
  fs.writeSync(fd, data)
  fs.fsyncSync(fd)
  fs.closeSync(fd)
  fs.renameSync(tmp, file)
}

function quarantine(file: string, bytes: string): void {
  let name = file + ".partial"
  let count = 2
  while (fs.existsSync(name)) {
    name = file + ".partial-" + String(count)
    count += 1
  }
  durableWrite(name, bytes)
  fs.rmSync(file, { recursive: false, force: true })
}

function withLock<T>(file: string, body: () => T): T {
  const lock = file + ".lock"
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const started = Date.now()
  for (;;) {
    try {
      if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs > 10000) {
        fs.rmSync(lock, { recursive: false, force: true })
      }
      const fd = fs.openSync(lock, "wx")
      fs.closeSync(fd)
      break
    } catch (error) {
      if (Date.now() - started > 4000) throw new Error("workspace write is busy")
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try {
    return body()
  } finally {
    fs.rmSync(lock, { recursive: false, force: true })
  }
}

function rejectForbidden(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) rejectForbidden(item)
    return
  }
  if (!isRecord(value)) return
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.indexOf(key) !== -1 || FORBIDDEN_KEYS.indexOf(key.toLowerCase()) !== -1) {
      throw new Error("workspace field is not allowed")
    }
    rejectForbidden(value[key])
  }
}

function stringField(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("workspace snapshot is invalid")
  return value
}

function stringMap(value: Record<string, unknown>): Record<string, string> {
  const files: Record<string, string> = {}
  for (const key of Object.keys(value)) {
    if (typeof value[key] !== "string") throw new Error("workspace snapshot is invalid")
    files[key] = value[key]
  }
  return files
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "workspace failed"
}
