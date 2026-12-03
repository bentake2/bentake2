import { randomBytes } from "crypto"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import {
  datasetDirectory,
  readControlFile,
  retrieveCases,
  retrieveConversation,
  retrieveIdentity,
  retrieveIssues,
  retrieveLaterStatus,
  retrieveRelated,
  sealAppliedIdentity,
  type AdapterResponse,
  type AppliedGrant,
} from "./adapters"
import { ALLOWED, run, type RunResult } from "./engine"
import {
  addSeconds,
  allocateFictionalTime,
  describeActivities,
  gatedFile,
  handoffIdFor,
  loadProfiles,
  orderByTimeAndId,
  ownerProposal,
  POLICY_VERSION,
  profileFor,
  REQUEST_PATTERN,
  type Activity,
  type ClockFace,
  type StoredDecision,
} from "./lifecycle"
import {
  applyTaskStatus,
  blockersFrom,
  checkDeskRequest,
  contributionsFrom,
  DESK_LIMIT,
  dutiesFromState,
  followUpsFrom,
  neutralizeDeskText,
  notesFrom,
  tasksFromState,
  type DeskEvent,
  type DeskRequest,
  type DeskView,
} from "./desk"
import { agencyHistoryReport, composeSavedReport, concernsReport } from "./narrative"
import { tripwire } from "./text"

export const WORKSPACE_SCHEMA_P1 = "sentinel.workspace.v0.2.p1"
export const WORKSPACE_SCHEMA_P2 = "sentinel.workspace.v0.2.p2"
export const WORKSPACE_SCHEMA = "sentinel.workspace.v0.2.p3"
export const WORKSPACE_SCHEMA_P5 = "sentinel.workspace.v0.2.p5"
export const WORKSPACE_SCHEMA_P6 = "sentinel.workspace.v0.2.p6"
export const REPORT_TYPES = ["executive", "progress", "responsibility", "concerns", "closure_readiness", "final", "historical", "agency_history"]
export { loadProfiles, POLICY_VERSION }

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

export interface ActRequest {
  expectedRevision: string
  requestId: string
  action: string
  actorRole: string
  evidenceIds: string[]
  targetType: string
  targetId: string | null
  satisfactionOutcome?: string
}

export interface ActResult extends WorkspaceResumeResult {
  actId: string
  outcome: "" | "applied" | "refused"
  refusalReason: string
  requestId: string
  fictionalAt: string
  receivedAt: string
  idempotent: boolean
}

export interface ActivityPreview {
  ok: boolean
  errors: string[]
  workspaceId: string
  revision: string
  profileReady: boolean
  handoffGenerated: boolean
  activities: Activity[]
  decisions: Array<{
    actId: string
    requestId: string
    action: string
    actorRole: string
    at: string
    receivedAt: string
    outcome: "applied" | "refused"
    refusalReason: string
    replay: boolean
  }>
  state: Record<string, unknown> | null
  files: Record<string, string>
  sources: SourcePanel[]
  desk: DeskView | null
  cutoffs: string[]
  savedReports: SavedReportSummary[]
}

export interface SavedReportSummary {
  reportId: string
  reportType: string
  cutoff: string
  sourceRevision: string
  generatedAt: string
  status: "draft" | "simulated"
}

export interface WorkspaceSummary {
  workspaceId: string
  agencyId: string
  fixtureId: string
  mode: string
  createdAt: string
  available: boolean
  revision: string
  lastActivity: string
}

interface Cutoffs {
  initialAssessmentAsOf: string
  progressReportAsOf: string
  closureAssessmentAsOf: string
  finalReportAsOf: string
}

export interface RetrievalRecord {
  source: "slack" | "salesforce" | "jira"
  operation: string
  snapshotId: string
  agencyScope: string
  coverage: string
  recordIds: string[]
  excludedCount: number
  missing: string[]
  validationFailures: string[]
  evidenceAvailableAt: string[]
  retrievedAt: string
  provenance: string[]
}

export interface SourcePanel {
  source: "slack" | "salesforce" | "jira"
  status: "not_retrieved" | "retrieved"
  availability: string
  snapshotId: string
  recordCount: number | null
  coverage: string
  errors: string[]
  missing: string[]
  evidenceRefs: string[]
  excludedCount: number
}

interface SnapshotEvent {
  eventId: string
  seq: number
  kind: "source_snapshot"
  fixtureId: string
  files: Record<string, unknown>
  absent: string[]
  requestId?: string
  retrievals?: RetrievalRecord[]
}

interface DecisionEvent {
  eventId: string
  seq: number
  kind: "decision_recorded"
  actId: string
  requestId: string
  action: string
  actorRole: string
  at: string
  evidenceIds: string[]
  targetType: string
  targetId: string | null
  satisfactionOutcome?: string
  fictionalSimulation: true
  expectedRevision: string
  policyVersion: string
  receivedAt: string
  outcome: "applied" | "refused"
  refusalReason: string
  replay: boolean
  derived: true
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

interface SavedReportEvent {
  eventId: string
  seq: number
  kind: "saved_report"
  reportId: string
  requestId: string
  reportType: string
  workspaceId: string
  sourceRevision: string
  cutoff: string
  generatedAt: string
  policyVersion: string
  proposerId: string
  proposerVersion: string
  snapshotId: string
  content: string
  status: "draft" | "simulated"
  derived: true
}

type JournalEvent = SnapshotEvent | ReportEvent | ResumeEvent | DecisionEvent | DeskEvent | SavedReportEvent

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

export function attachProfile(root: string, workspaceId: string, profileId: string, expectedRevision: string, requestId: string): WorkspaceResumeResult {
  const empty = rejected(workspaceId, "", profileId, "coordination")
  try {
    const id = assertId(workspaceId)
    const profile = profileFor(profileId)
    if (!profile) return { ...empty, errors: ["evidence profile is not allowed"] }
    if (!REQUEST_PATTERN.test(requestId)) return { ...empty, errors: ["request id is invalid"] }
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const journal = loadExisting(file, id)
      if (journal.mode !== "coordination") throw new Error("scenario demonstrations do not take an evidence profile")
      if (journal.agencyId !== profile.agencyId) throw new Error("evidence profile does not match the agency candidate")
      const existing = journal.events.filter((event) => event.kind === "source_snapshot" && event.requestId === requestId)[0]
      if (existing && existing.kind === "source_snapshot") {
        const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-profile-"))
        const executed = runPrepared(journal, outRoot, id, "profile-" + id)
        return { ...present(executed, journal, false), idempotent: true } as WorkspaceResumeResult
      }
      if (journal.events.some((event) => event.kind === "decision_recorded")) throw new Error("evidence profile is fixed after the first decision")
      if (journal.revision !== expectedRevision) throw new Error("revision conflict")
      const loaded = initialRetrieval(profile.profileId, { workspaceId: id, agencyId: journal.agencyId })
      journal.fixtureId = profile.profileId
      pushEvent(journal, {
        kind: "source_snapshot",
        fixtureId: profile.profileId,
        files: loaded.files,
        absent: loaded.absent,
        requestId,
        retrievals: loaded.retrievals,
      })
      const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-profile-"))
      const executed = executeSnapshot(journal, outRoot, id, "profile-" + id)
      if (!executed.ok) return { ...empty, ...executed, workspaceId: id }
      const saved = commit(file, journal)
      return present(executed, saved, false)
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function submitAct(root: string, workspaceId: string, request: ActRequest): ActResult {
  const empty = actRejected(workspaceId, request.requestId)
  try {
    validateActRequest(request)
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const journal = loadExisting(file, id)
      if (journal.mode !== "coordination") throw new Error("scenario demonstrations do not accept new acts")
      const duplicate = journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded" && event.requestId === request.requestId)[0]
      if (duplicate) {
        if (!sameRequest(duplicate, request)) throw new Error("request id was already used")
        const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-act-"))
        const executed = runPrepared(journal, outRoot, id, "act-replay-" + duplicate.actId)
        if (!executed.ok) return { ...empty, ...executed, outcome: "refused", refusalReason: executed.errors.join(" "), actId: duplicate.actId, fictionalAt: duplicate.at, receivedAt: duplicate.receivedAt, idempotent: true }
        return { ...present(executed, journal, true), outcome: duplicate.outcome, refusalReason: duplicate.refusalReason, actId: duplicate.actId, requestId: request.requestId, fictionalAt: duplicate.at, receivedAt: duplicate.receivedAt, idempotent: true }
      }
      if (journal.revision !== request.expectedRevision) throw new Error("revision conflict")
      const snapshot = latestSnapshot(journal)
      if (snapshot.fixtureId === "preliminary") throw new Error("evidence profile is required")
      assertOwnEvidence(root, id, snapshot, request, identityApplied(journal) || request.action === "identity_confirmation")
      const clock = clockFace(snapshot)
      const evidenceAt = evidenceReady(snapshot, request.evidenceIds, identityApplied(journal) && request.action !== "identity_confirmation")
      const at = allocateFictionalTime(request.action, clock, storedDecisions(journal), evidenceAt)
      const actId = nextActId(journal)
      const act = replayAct(actId, request, at)
      const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-act-"))
      const executed = runPrepared(journal, outRoot, id, "act-" + actId, [act])
      const judged = judgeAct(executed, actId, request.action)
      const reportRun = scopedAfterIdentity(journal, snapshot, request, judged, act, id)
      const receivedAt = new Date().toISOString()
      pushEvent(journal, {
        kind: "decision_recorded",
        actId,
        requestId: request.requestId,
        action: request.action,
        actorRole: request.actorRole,
        at,
        evidenceIds: request.evidenceIds.slice(),
        targetType: request.targetType,
        targetId: request.targetId,
        satisfactionOutcome: request.satisfactionOutcome,
        fictionalSimulation: true,
        expectedRevision: request.expectedRevision,
        policyVersion: POLICY_VERSION,
        receivedAt,
        outcome: judged.outcome,
        refusalReason: judged.reason,
        replay: judged.replay,
        derived: true,
      })
      appendReport(journal, reportRun)
      const saved = commit(file, journal)
      if (!reportRun.ok) {
        return { ...empty, ...reportRun, workspaceId: id, revision: saved.revision, outcome: judged.outcome || "refused", refusalReason: judged.reason || reportRun.errors.join(" "), actId, requestId: request.requestId, fictionalAt: at, receivedAt, idempotent: false }
      }
      return { ...present(reportRun, saved, true), outcome: judged.outcome, refusalReason: judged.reason, actId, requestId: request.requestId, fictionalAt: at, receivedAt, idempotent: false }
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

function requestUsed(journal: Journal, requestId: string): boolean {
  return journal.events.some((event) => {
    if (event.kind === "decision_recorded" || event.kind === "desk_recorded" || event.kind === "saved_report") return event.requestId === requestId
    return event.kind === "source_snapshot" && event.requestId === requestId
  })
}

function deskView(journal: Journal, state: Record<string, unknown>): DeskView {
  const events = journal.events.filter((event): event is DeskEvent => event.kind === "desk_recorded")
  const decisions = journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded")
  const closure = isRecord(state.closure) && typeof state.closure.decision === "string" ? state.closure.decision : ""
  return {
    tasks: applyTaskStatus(tasksFromState(state), events),
    responsibilities: dutiesFromState(state),
    notes: notesFrom(events),
    blockers: blockersFrom(events),
    followUps: followUpsFrom(events),
    contributions: contributionsFrom(events, decisions.map((event) => ({
      action: event.action,
      actorRole: event.actorRole,
      targetId: event.targetId,
      outcome: event.outcome,
      evidenceIds: event.evidenceIds,
      at: event.at,
      receivedAt: event.receivedAt,
    }))),
    closureReadiness: closure,
    lifecycle: typeof state.stoppingPoint === "string" ? state.stoppingPoint : "",
    limitation: DESK_LIMIT,
  }
}

function targetCatalog(workspaceId: string, state: Record<string, unknown>, snapshot: SnapshotEvent, events: DeskEvent[]): Set<string> {
  const ids = evidenceCatalog(snapshot, state)
  ids.add(workspaceId)
  for (const task of tasksFromState(state)) ids.add(task.id)
  for (const event of events) ids.add(event.deskId)
  return ids
}

function evidenceCatalog(snapshot: SnapshotEvent, state: Record<string, unknown>): Set<string> {
  const ids = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value === "string" && value.length > 0) ids.add(value)
  }
  const files = snapshot.files
  const rows = (name: string, key: string) => {
    const file = files[name]
    if (!isRecord(file)) return
    const list = file[key]
    if (!Array.isArray(list)) return
    for (const row of list) {
      if (!isRecord(row)) continue
      for (const field of ["caseId", "issueId", "tagId", "messageId", "updateId", "contributionId", "historyId", "relationshipId", "candidateId"]) add(row[field])
    }
  }
  rows("cases.json", "cases")
  rows("jira.json", "issues")
  rows("tags.json", "tags")
  rows("conversation.json", "messages")
  rows("status.json", "updates")
  rows("contributions.json", "contributions")
  rows("history.json", "history")
  rows("duplicates.json", "relationships")
  rows("identity.json", "candidates")
  const conversation = files["conversation.json"]
  if (isRecord(conversation)) add(conversation.conversationId)
  if (Array.isArray(state.actionIds)) state.actionIds.forEach(add)
  for (const task of tasksFromState(state)) {
    add(task.id)
    task.evidenceIds.forEach(add)
  }
  return ids
}

export function previewActivities(root: string, workspaceId: string): ActivityPreview {
  const empty: ActivityPreview = {
    ok: false,
    errors: [],
    workspaceId,
    revision: "",
    profileReady: false,
    handoffGenerated: false,
    activities: [],
    decisions: [],
    state: null,
    files: {},
    sources: [],
    desk: null,
    cutoffs: [],
    savedReports: [],
  }
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    const journal = loadExisting(file, id)
    const snapshot = latestSnapshot(journal)
    const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-preview-"))
    const executed = runPrepared(journal, outRoot, id, "preview-" + id)
    if (!executed.ok) return { ...empty, errors: executed.errors, revision: journal.revision }
    const reports = historicalReports(executed.outDir, executed.files)
    const state = JSON.parse(fs.readFileSync(path.join(executed.outDir, "state.json"), "utf8")) as Record<string, unknown>
    const built = activityView(journal, snapshot, reports, state)
    return {
      ok: true,
      errors: [],
      workspaceId: id,
      revision: journal.revision,
      profileReady: snapshot.fixtureId !== "preliminary",
      handoffGenerated: built.handoffGenerated,
      activities: built.activities,
      decisions: decisionViews(journal),
      state: publicState(state, identityApplied(journal)),
      files: publicReports(reports, identityApplied(journal)),
      sources: sourcePanels(journal),
      desk: deskView(journal, state),
      cutoffs: cutoffChoices(snapshot),
      savedReports: savedReportSummaries(journal),
      }
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function configureSources(root: string, workspaceId: string, datasetId: string, expectedRevision: string, requestId: string): WorkspaceResumeResult {
  const empty = rejected(workspaceId, "", datasetId, "coordination")
  try {
    const id = assertId(workspaceId)
    const dataset = profileFor(datasetId)
    if (!dataset) return { ...empty, errors: ["fictional dataset is not allowed"] }
    if (!REQUEST_PATTERN.test(requestId)) return { ...empty, errors: ["request id is invalid"] }
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const journal = loadExisting(file, id)
      if (journal.mode !== "coordination") throw new Error("scenario demonstrations do not take a source dataset")
      if (journal.agencyId !== dataset.agencyId) throw new Error("fictional dataset does not match the agency candidate")
      const existing = journal.events.filter((event) => event.kind === "source_snapshot" && event.requestId === requestId)[0]
      if (existing && existing.kind === "source_snapshot") {
        const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-source-"))
        const executed = runPrepared(journal, outRoot, id, "source-" + id)
        return { ...present(executed, journal, false), idempotent: true } as WorkspaceResumeResult
      }
      if (journal.events.some((event) => event.kind === "decision_recorded")) throw new Error("source dataset is fixed after the first decision")
      if (journal.revision !== expectedRevision) throw new Error("revision conflict")
      const loaded = initialRetrieval(dataset.profileId, { workspaceId: id, agencyId: journal.agencyId })
      journal.fixtureId = dataset.profileId
      pushEvent(journal, {
        kind: "source_snapshot",
        fixtureId: dataset.profileId,
        files: loaded.files,
        absent: loaded.absent,
        requestId,
        retrievals: loaded.retrievals,
      })
      const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-source-"))
      const executed = executeSnapshot(journal, outRoot, id, "source-" + id)
      if (!executed.ok) return { ...empty, ...executed, workspaceId: id }
      const saved = commit(file, journal)
      return present(executed, saved, false)
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function appendLaterEvidence(root: string, workspaceId: string, expectedRevision: string, requestId: string): WorkspaceResumeResult {
  const empty = rejected(workspaceId, "", "", "coordination")
  try {
    const id = assertId(workspaceId)
    if (!REQUEST_PATTERN.test(requestId)) return { ...empty, errors: ["request id is invalid"] }
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const journal = loadExisting(file, id)
      if (journal.mode !== "coordination") throw new Error("scenario demonstrations do not take later evidence")
      if (!identityApplied(journal)) throw new Error("later evidence waits for identity confirmation")
      const existing = journal.events.filter((event) => event.kind === "source_snapshot" && event.requestId === requestId)[0]
      if (existing) {
        const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-later-"))
        const executed = runPrepared(journal, outRoot, id, "later-" + id)
        return { ...present(executed, journal, false), idempotent: true } as WorkspaceResumeResult
      }
      if (journal.revision !== expectedRevision) throw new Error("revision conflict")
      const snapshot = latestSnapshot(journal)
      const accountId = accountFromSnapshot(snapshot, appliedIdentityTarget(journal))
      if (!accountId) throw new Error("later evidence waits for identity confirmation")
      const later = retrieveLaterStatus(snapshot.fixtureId, { workspaceId: id, agencyId: journal.agencyId, accountId, grant: sealAppliedIdentity(id, accountId) })
      if (later.coverage === "unavailable") throw new Error("later evidence is unavailable")
      if (later.coverage === "failed") throw new Error(later.validationFailures.join(" ") || "later evidence failed")
      const incoming = later.records["later-status.json"]
      const added = inScopeUpdates(snapshot, isRecord(incoming) && Array.isArray(incoming.updates) ? incoming.updates : [])
      if (isRecord(incoming) && Array.isArray(incoming.updates) && incoming.updates.length > 0 && added.length === 0) throw new Error("later evidence is outside the confirmed agency")
      const tagRecord = later.records["later-tags.json"]
      const addedTags = acceptedLaterTags(snapshot, isRecord(tagRecord) && Array.isArray(tagRecord.tags) ? tagRecord.tags : [])
      const current = snapshot.files["status.json"]
      const updates = isRecord(current) && Array.isArray(current.updates) ? current.updates.slice() : []
      const currentTags = snapshot.files["tags.json"]
      const tags = isRecord(currentTags) && Array.isArray(currentTags.tags) ? currentTags.tags.slice() : []
      const files: Record<string, unknown> = {
        ...snapshot.files,
        "status.json": { ...(isRecord(current) ? current : { updates: [] }), updates: updates.concat(added) },
        "tags.json": { ...(isRecord(currentTags) ? currentTags : { tags: [] }), tags: tags.concat(addedTags) },
      }
      pushEvent(journal, {
        kind: "source_snapshot",
        fixtureId: snapshot.fixtureId,
        files,
        absent: snapshot.absent.filter((name) => !files[name]),
        requestId,
        retrievals: [slimRetrieval(later)],
      })
      const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-later-"))
      const executed = executeSnapshot(journal, outRoot, id, "later-" + id)
      if (!executed.ok) return { ...empty, ...executed, workspaceId: id }
      const saved = commit(file, journal)
      return present(executed, saved, false)
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export interface DeskResult {
  ok: boolean
  errors: string[]
  workspaceId: string
  revision: string
  deskId: string
  requestId: string
  fictionalAt: string
  receivedAt: string
  idempotent: boolean
}

export function submitDesk(root: string, workspaceId: string, request: DeskRequest): DeskResult {
  const empty: DeskResult = { ok: false, errors: [], workspaceId, revision: "", deskId: "", requestId: request.requestId || "", fictionalAt: "", receivedAt: "", idempotent: false }
  try {
    const id = assertId(workspaceId)
    if (!REQUEST_PATTERN.test(request.requestId)) return { ...empty, errors: ["request id is invalid"] }
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const journal = loadExisting(file, id)
      if (journal.mode !== "coordination") throw new Error("scenario demonstrations do not take operational records")
      if (!identityApplied(journal)) throw new Error("operational records wait for identity confirmation")
      const existing = journal.events.filter((event): event is DeskEvent => event.kind === "desk_recorded" && event.requestId === request.requestId)[0]
      if (existing) {
        return { ok: true, errors: [], workspaceId: id, revision: journal.revision, deskId: existing.deskId, requestId: request.requestId, fictionalAt: existing.fictionalAt, receivedAt: existing.receivedAt, idempotent: true }
      }
      if (requestUsed(journal, request.requestId)) throw new Error("request id was already used")
      if (journal.revision !== request.expectedRevision) throw new Error("revision conflict")
      const snapshot = latestSnapshot(journal)
      const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-desk-"))
      const executed = runPrepared(journal, outRoot, id, "desk-" + id)
      if (!executed.ok) return { ...empty, errors: executed.errors, revision: journal.revision }
      const state = JSON.parse(fs.readFileSync(path.join(executed.outDir, "state.json"), "utf8")) as Record<string, unknown>
      const deskEvents = journal.events.filter((event): event is DeskEvent => event.kind === "desk_recorded")
      const failure = checkDeskRequest(request, targetCatalog(id, state, snapshot, deskEvents), evidenceCatalog(snapshot, state), deskEvents)
      if (failure) return { ...empty, errors: [failure], revision: journal.revision }
      const clock = snapshot.files["clock.json"]
      const progress = isRecord(clock) && typeof clock.progressReportAsOf === "string" ? clock.progressReportAsOf : "2026-11-06T17:00:00-05:00"
      const fictionalAt = addSeconds(progress, 60 * (deskEvents.length + 1))
      const receivedAt = new Date().toISOString()
      const deskId = "desk-" + String(deskEvents.length + 1).padStart(4, "0")
      pushEvent(journal, {
        kind: "desk_recorded",
        deskId,
        requestId: request.requestId,
        command: request.command,
        actorRole: request.actorRole,
        targetType: request.targetType,
        targetId: request.targetId,
        text: request.text ? neutralizeDeskText(request.text) : "",
        evidenceIds: request.evidenceIds.slice(),
        status: request.command === "task_status" ? request.status : request.command === "address_blocker" ? "addressed" : request.command === "complete_follow_up" ? "completed" : request.command === "note" ? "recorded" : "open",
        fictionalAt,
        receivedAt,
        recordedRevision: journal.revision,
        dueAt: request.dueAt || null,
        source: "operator",
      })
      const saved = commit(file, journal)
      return { ok: true, errors: [], workspaceId: id, revision: saved.revision, deskId, requestId: request.requestId, fictionalAt, receivedAt, idempotent: false }
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function readScopedEvidence(root: string, workspaceId: string, suppliedAccountId?: string): { ok: boolean; errors: string[]; recordIds: string[] } {
  try {
    const id = assertId(workspaceId)
    const journal = loadExisting(workspaceFile(root, id), id)
    if (!identityApplied(journal)) return { ok: false, errors: ["identity is not confirmed"], recordIds: [] }
    const snapshot = latestSnapshot(journal)
    const accountId = accountFromSnapshot(snapshot, appliedIdentityTarget(journal))
    if (!accountId) return { ok: false, errors: ["identity is not confirmed"], recordIds: [] }
    if (suppliedAccountId !== undefined && suppliedAccountId !== accountId) return { ok: false, errors: ["account is not the confirmed agency"], recordIds: [] }
    const grant = sealAppliedIdentity(id, accountId)
    const scoped = collectScoped(snapshot.fixtureId, { workspaceId: id, agencyId: journal.agencyId, accountId, grant }, messageIds(snapshot))
    return { ok: true, errors: [], recordIds: scoped.retrievals.flatMap((item) => item.recordIds) }
  } catch (error) {
    return { ok: false, errors: [messageOf(error)], recordIds: [] }
  }
}

export interface ReportResult {
  ok: boolean
  errors: string[]
  workspaceId: string
  revision: string
  reportId: string
  reportType: string
  cutoff: string
  generatedAt: string
  status: "draft" | "simulated" | ""
  content: string
  idempotent: boolean
  sourceRevision: string
}

export function generateReport(root: string, workspaceId: string, request: { expectedRevision: string; requestId: string; reportType: string; cutoff: string }): ReportResult {
  const empty: ReportResult = { ok: false, errors: [], workspaceId, revision: "", reportId: "", reportType: request.reportType || "", cutoff: request.cutoff || "", generatedAt: "", status: "", content: "", idempotent: false, sourceRevision: "" }
  try {
    const id = assertId(workspaceId)
    if (!REQUEST_PATTERN.test(request.requestId)) return { ...empty, errors: ["request id is invalid"] }
    if (REPORT_TYPES.indexOf(request.reportType) === -1) return { ...empty, errors: ["report type is not allowed"] }
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const journal = loadExisting(file, id)
      if (journal.mode !== "coordination") throw new Error("scenario demonstrations do not generate saved reports")
      if (!identityApplied(journal)) throw new Error("reports wait for identity confirmation")
      const existing = journal.events.filter((event): event is SavedReportEvent => event.kind === "saved_report" && event.requestId === request.requestId)[0]
      if (existing) return reportResult(journal, existing, true)
      if (requestUsed(journal, request.requestId)) throw new Error("request id was already used")
      if (journal.revision !== request.expectedRevision) throw new Error("revision conflict")
      const snapshot = latestSnapshot(journal)
      const choices = cutoffChoices(snapshot)
      if (choices.indexOf(request.cutoff) === -1) throw new Error("cutoff is not a fictional clock stamp")
      const decisionsBefore = journal.events.filter((event) => event.kind === "decision_recorded").map((event) => event.eventId)
      const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-report-"))
      const executed = runPrepared(journal, outRoot, id, "report-" + id, [], request.cutoff)
      if (!executed.ok) return { ...empty, errors: executed.errors, revision: journal.revision }
      const decisionsAfter = journal.events.filter((event) => event.kind === "decision_recorded").map((event) => event.eventId)
      if (decisionsBefore.join() !== decisionsAfter.join()) throw new Error("report generation changed a lifecycle decision")
      const state = JSON.parse(fs.readFileSync(path.join(executed.outDir, "state.json"), "utf8")) as Record<string, unknown>
      const generatedAt = new Date().toISOString()
      const saved = composeFromRun(root, journal, state, request.reportType, request.cutoff, snapshot.eventId, executed.outDir, generatedAt)
      const reportId = "rpt-" + String(journal.events.filter((event) => event.kind === "saved_report").length + 1).padStart(4, "0")
      pushEvent(journal, {
        kind: "saved_report",
        reportId,
        requestId: request.requestId,
        reportType: request.reportType,
        workspaceId: id,
        sourceRevision: journal.revision,
        cutoff: request.cutoff,
        generatedAt,
        policyVersion: POLICY_VERSION,
        proposerId: saved.proposerId,
        proposerVersion: saved.proposerVersion,
        snapshotId: snapshot.eventId,
        content: saved.content,
        status: saved.status,
        derived: true,
      })
      const committed = commit(file, journal)
      const stored = committed.events.filter((event): event is SavedReportEvent => event.kind === "saved_report" && event.reportId === reportId)[0]
      return reportResult(committed, stored, false)
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function readSavedReport(root: string, workspaceId: string, reportId: string): ReportResult {
  const empty: ReportResult = { ok: false, errors: [], workspaceId, revision: "", reportId, reportType: "", cutoff: "", generatedAt: "", status: "", content: "", idempotent: false, sourceRevision: "" }
  try {
    const id = assertId(workspaceId)
    if (!/^rpt-[0-9]{4}$/.test(reportId)) return { ...empty, errors: ["report id is invalid"] }
    const journal = loadExisting(workspaceFile(root, id), id)
    const stored = journal.events.filter((event): event is SavedReportEvent => event.kind === "saved_report" && event.reportId === reportId && event.workspaceId === id)[0]
    if (!stored) return { ...empty, errors: ["report was not found"] }
    return reportResult(journal, stored, false)
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

function reportResult(journal: Journal, stored: SavedReportEvent, idempotent: boolean): ReportResult {
  return {
    ok: true,
    errors: [],
    workspaceId: journal.workspaceId,
    revision: journal.revision,
    reportId: stored.reportId,
    reportType: stored.reportType,
    cutoff: stored.cutoff,
    generatedAt: stored.generatedAt,
    status: stored.status,
    content: stored.content,
    idempotent,
    sourceRevision: stored.sourceRevision,
  }
}

function composeFromRun(root: string, journal: Journal, state: Record<string, unknown>, reportType: string, cutoff: string, snapshotId: string, outDir: string, generatedAt: string): { content: string; status: "draft" | "simulated"; proposerId: string; proposerVersion: string } {
  const limit = Date.parse(cutoff)
  const deskEvents = journal.events.filter((event): event is DeskEvent => event.kind === "desk_recorded" && Date.parse(event.fictionalAt) <= limit)
  const tasks = applyTaskStatus(tasksFromState(state), deskEvents)
  const duties = dutiesFromState(state)
  const deskLines = [
    ...tasks.map((task) => "Task " + task.id + " category " + task.category + " status " + task.status + " (operator record, not source evidence)."),
    ...duties.map((duty) => "Responsibility " + duty.duty + " role " + duty.role + " proposed " + String(duty.proposed) + " confirmed " + String(duty.confirmed) + "."),
    ...notesFrom(deskEvents).map((note) => "Operator note " + note.deskId + ": " + note.text),
    ...blockersFrom(deskEvents).map((item) => "Blocker " + item.deskId + " status " + item.status + ": " + item.text),
    ...followUpsFrom(deskEvents).map((item) => "Follow-up " + item.deskId + " status " + item.status + ": " + item.text),
  ]
  const decisionLines = journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded" && Date.parse(event.at) <= limit && !(reportType === "final" && event.action === "standing_determination")).map((event) => event.outcome + " " + event.action + " " + event.actId + " at " + event.at + (event.refusalReason ? " (" + event.refusalReason + ")" : "") + ".")
  const concernSource = state.viewAsOf && Array.isArray(state.viewConcerns) ? state.viewConcerns : state.concerns
  const rows = Array.isArray(concernSource) ? concernSource.filter(isRecord).map((row) => ({
    id: typeof row.id === "string" ? row.id : "",
    disposition: typeof row.disposition === "string" ? row.disposition : "",
    reason: typeof row.reason === "string" ? row.reason : "",
  })).filter((row) => row.id) : []
  const intelligence = isRecord(state.intelligence) ? state.intelligence : {}
  const closure = isRecord(state.closure) ? state.closure : {}
  const closed = closure.decision === "applied"
  const body = reportType === "agency_history"
    ? agencyFacts(root, journal, cutoff)
    : reportType === "concerns"
      ? concernsReport(rows, cutoff)
      : reportType === "historical"
        ? [readEngineBody(outDir, "assessment.md"), readEngineBody(outDir, "closure-readiness.md"), readEngineBody(outDir, "closure-report.md")].join("\n\n")
        : readEngineBody(outDir, bodyFile(reportType))
  const composed = composeSavedReport({
    reportType,
    cutoff,
    workspaceId: journal.workspaceId,
    agencyId: journal.agencyId,
    body,
    deskLines,
    decisionLines,
    concernLines: concernsReport(rows, cutoff).split("\n"),
    limitation: "Requested fictional cutoff " + cutoff + ". Evidence, operator records, and lifecycle acts later than this cutoff were omitted. Source snapshot " + snapshotId + ". Narrative headings keep the engine clock. If a heading names a later clock, this sentence is the boundary; current state was not substituted silently.",
    closed: reportType === "final" && closed,
    proposerId: typeof intelligence.proposerId === "string" ? intelligence.proposerId : "",
    proposerVersion: typeof intelligence.proposerVersion === "string" ? intelligence.proposerVersion : "",
    policyVersion: POLICY_VERSION,
    sourceRevision: journal.revision,
    snapshotId,
    engineWindow: engineWindowName(latestSnapshot(journal).files["clock.json"], cutoff),
    evidenceIds: evidenceVisibleAt(latestSnapshot(journal).files, cutoff),
    generatedAt,
  })
  return {
    content: composed.content,
    status: composed.status,
    proposerId: typeof intelligence.proposerId === "string" ? intelligence.proposerId : "",
    proposerVersion: typeof intelligence.proposerVersion === "string" ? intelligence.proposerVersion : "",
  }
}

function bodyFile(reportType: string): string {
  if (reportType === "executive") return "assessment.md"
  if (reportType === "progress") return "progress.md"
  if (reportType === "responsibility") return "ownership.md"
  if (reportType === "closure_readiness") return "closure-readiness.md"
  return "closure-report.md"
}

function readEngineBody(outDir: string, name: string): string {
  const file = path.join(outDir, name)
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "The narrative writer did not produce " + name + " at this cutoff."
}

function agencyFacts(root: string, journal: Journal, cutoff: string): string {
  const limit = Date.parse(cutoff)
  const simulated: string[] = []
  const preliminary: string[] = []
  const demonstrations: string[] = []
  for (const item of listWorkspaceSummaries(root)) {
    if (item.agencyId !== journal.agencyId) continue
    if (item.mode === "scenario") {
      demonstrations.push(item.workspaceId)
      continue
    }
    const other = loadExisting(workspaceFile(root, item.workspaceId), item.workspaceId)
    const formal = other.events.some((event) => event.kind === "decision_recorded" && event.action === "formal_escalation_approval" && event.outcome === "applied" && Date.parse(event.at) <= limit)
    if (formal) simulated.push(item.workspaceId)
    else preliminary.push(item.workspaceId)
  }
  const snapshot = latestSnapshot(journal)
  const filtered = filterSnapshotFiles(snapshot.files, cutoff)
  const history = filtered["history.json"]
  const records = isRecord(history) && Array.isArray(history.records) ? history.records.filter(isRecord) : []
  const verified = records.filter((row) => row.kind === "formal" && row.coverageNote === "cited" && typeof row.historyId === "string").map((row) => String(row.historyId))
  const unknownCoverage = records.filter((row) => row.coverageNote !== "cited").length
  const reopened = records.filter((row) => (row.kind === "reopening" || row.kind === "reopened") && typeof row.historyId === "string").map((row) => String(row.historyId))
  return agencyHistoryReport({
    agencyId: journal.agencyId,
    verifiedFormal: Array.from(new Set(verified)),
    unknownCoverage,
    simulatedFormal: simulated,
    reopened,
    preliminary,
    demonstrations,
    routineNote: "Routine support and preliminary coordination are not formal escalations and are not added to the verified count.",
  })
}

export function recomputeAssessment(root: string, workspaceId: string): { ok: boolean; errors: string[]; assessment: string; concerns: unknown; responsibilities: unknown; operationalAssessment: unknown; closure: unknown; lifecycle: unknown } {
  const empty = { ok: false, errors: [] as string[], assessment: "", concerns: null as unknown, responsibilities: null as unknown, operationalAssessment: null as unknown, closure: null as unknown, lifecycle: null as unknown }
  try {
    const id = assertId(workspaceId)
    const journal = loadExisting(workspaceFile(root, id), id)
    const executed = runPrepared(journal, fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-recompute-")), id, "recompute-" + id)
    if (!executed.ok) return { ...empty, errors: executed.errors }
    const assessmentPath = path.join(executed.outDir, "assessment.md")
    const state = JSON.parse(fs.readFileSync(path.join(executed.outDir, "state.json"), "utf8")) as Record<string, unknown>
    return {
      ok: true,
      errors: [],
      assessment: fs.existsSync(assessmentPath) ? fs.readFileSync(assessmentPath, "utf8") : "",
      concerns: state.concerns,
      responsibilities: state.responsibilities,
      operationalAssessment: state.operationalAssessment,
      closure: state.closure,
      lifecycle: state.lifecycle,
    }
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

function engineWindowName(clock: unknown, cutoff: string): string {
  if (!isRecord(clock)) return "not named"
  const names = ["activatedAt", "initialAssessmentAsOf", "progressReportAsOf", "closureAssessmentAsOf", "finalReportAsOf", "standingAsOf"]
  const found = names.filter((name) => clock[name] === cutoff)
  return found.length ? found.join(", ") : "selected cutoff is not a named engine window"
}

export function evidenceVisibleAt(files: Record<string, unknown>, cutoff: string): string[] {
  const cutoffMs = Date.parse(cutoff)
  const ids: string[] = []
  const visit = (rows: unknown, idKey: string) => {
    if (!Array.isArray(rows)) return
    for (const row of rows) {
      if (!isRecord(row) || typeof row[idKey] !== "string" || typeof row.evidenceAvailableAt !== "string") continue
      if (Date.parse(row.evidenceAvailableAt) <= cutoffMs) ids.push(row[idKey])
    }
  }
  const conversation = files["conversation.json"]
  if (isRecord(conversation)) visit(conversation.messages, "messageId")
  visit(isRecord(files["cases.json"]) ? files["cases.json"].cases : [], "caseId")
  visit(isRecord(files["jira.json"]) ? files["jira.json"].issues : [], "issueId")
  visit(isRecord(files["tags.json"]) ? files["tags.json"].tags : [], "tagId")
  visit(isRecord(files["status.json"]) ? files["status.json"].updates : [], "updateId")
  visit(isRecord(files["duplicates.json"]) ? files["duplicates.json"].relationships : [], "relationshipId")
  visit(isRecord(files["contributions.json"]) ? files["contributions.json"].contributions : [], "contributionId")
  visit(isRecord(files["history.json"]) ? files["history.json"].records : [], "historyId")
  return ids
}

export function resumeWorkspace(root: string, workspaceId: string, outRoot: string, runId?: string, record = true): WorkspaceResumeResult {
  const empty = rejected(workspaceId, "", "", "")
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const journal = loadExisting(file, id)
      if (!record) {
        const viewed = runPrepared(journal, outRoot, id, runId || "open-" + id)
        if (!viewed.ok) return { ...empty, ...viewed, workspaceId: id, resumed: false }
        return present(viewed, journal, false)
      }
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

function lastActivityOf(journal: Journal): string {
  for (let index = journal.events.length - 1; index >= 0; index -= 1) {
    const event = journal.events[index]
    if (event.kind === "decision_recorded") return event.outcome + " " + event.action + " at " + event.at
    if (event.kind === "desk_recorded") return "operator " + event.command + " at " + event.fictionalAt
    if (event.kind === "saved_report") return "saved " + event.reportType + " " + event.reportId
  }
  return "created " + journal.createdAt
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
      rows.push({ workspaceId: name, agencyId: "", fixtureId: "", mode: "", createdAt: "", available: false, revision: "", lastActivity: "" })
      continue
    }
    rows.push({
      workspaceId: parsed.journal.workspaceId,
      agencyId: parsed.journal.agencyId,
      fixtureId: parsed.journal.fixtureId,
      mode: parsed.journal.mode,
      createdAt: parsed.journal.createdAt,
      available: true,
      revision: parsed.journal.revision,
      lastActivity: lastActivityOf(parsed.journal),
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

function runPrepared(journal: Journal, outRoot: string, id: string, runId: string, extraActs: ReplayAct[] = [], cutoff = ""): RunResult {
  const snapshot = latestSnapshot(journal)
  const prepared = engineView(journal, snapshot, extraActs, cutoff)
  if (cutoff) prepared.files = filterSnapshotFiles(prepared.files, cutoff)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-workspace-"))
  materialize(dir, prepared.files, prepared.absent)
  return run({ fixtureDir: dir, outRoot, runId, workspaceId: id, agencyId: journal.agencyId, viewAsOf: cutoff || undefined })
}

function appendReport(journal: Journal, result: RunResult): void {
  if (!result.ok) return
  pushEvent(journal, {
    kind: "report_snapshot",
    derived: true,
    authoritative: false,
    runId: result.runId,
    cutoffs: cutoffsOf(latestSnapshot(journal)),
    files: historicalReports(result.outDir, result.files),
  })
}

function executeSnapshot(journal: Journal, outRoot: string, id: string, runId: string, extraActs: ReplayAct[] = []): RunResult {
  const result = runPrepared(journal, outRoot, id, runId, extraActs)
  appendReport(journal, result)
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
  if (parsed.schema !== WORKSPACE_SCHEMA_P1 && parsed.schema !== WORKSPACE_SCHEMA_P2 && parsed.schema !== WORKSPACE_SCHEMA && parsed.schema !== WORKSPACE_SCHEMA_P5 && parsed.schema !== WORKSPACE_SCHEMA_P6) throw new Error("workspace schema is invalid")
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
  const actIds = events.filter((event) => event.kind === "decision_recorded").map((event) => event.actId)
  if (new Set(actIds).size !== actIds.length) throw new Error("duplicate workspace event")
  const requestIds = events.flatMap((event) => {
    if (event.kind === "decision_recorded" || event.kind === "desk_recorded" || event.kind === "saved_report") return [event.requestId]
    if (event.kind === "source_snapshot" && event.requestId) return [event.requestId]
    return []
  })
  if (new Set(requestIds).size !== requestIds.length) throw new Error("duplicate workspace event")
  return {
    schema: parsed.schema === WORKSPACE_SCHEMA_P1 ? WORKSPACE_SCHEMA_P1 : parsed.schema === WORKSPACE_SCHEMA_P2 ? WORKSPACE_SCHEMA_P2 : parsed.schema === WORKSPACE_SCHEMA_P5 ? WORKSPACE_SCHEMA_P5 : parsed.schema === WORKSPACE_SCHEMA_P6 ? WORKSPACE_SCHEMA_P6 : WORKSPACE_SCHEMA,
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
    const requestId = typeof value.requestId === "string" ? value.requestId : ""
    if (requestId && !REQUEST_PATTERN.test(requestId)) throw new Error("workspace event is invalid")
    return { eventId: value.eventId, seq: expectedSeq, kind: "source_snapshot", fixtureId: value.fixtureId, files: value.files, absent, requestId: requestId || undefined, retrievals: parseRetrievals(value.retrievals) }
  }
  if (value.kind === "decision_recorded") {
    return parseDecision(value, expectedSeq)
  }
  if (value.kind === "desk_recorded") return parseDesk(value, expectedSeq)
  if (value.kind === "saved_report") return parseSaved(value, expectedSeq)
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

interface ReplayAct {
  actId: string
  action: string
  actorRole: string
  at: string
  evidenceIds: string[]
  fictionalSimulation: true
  correctsActId: { state: "null" }
  targetId: { state: "null" } | { state: "value"; value: string }
  targetType: string
  satisfactionOutcome?: string
}

function parseDesk(value: Record<string, unknown>, seq: number): DeskEvent {
  const keys = ["eventId", "seq", "kind", "deskId", "requestId", "command", "actorRole", "targetType", "targetId", "text", "evidenceIds", "status", "fictionalAt", "receivedAt", "recordedRevision", "dueAt", "source"]
  for (const key of Object.keys(value)) {
    if (keys.indexOf(key) === -1) throw new Error("workspace event is invalid")
  }
  if (value.source !== "operator") throw new Error("workspace event is invalid")
  if (typeof value.deskId !== "string" || !/^desk-[0-9]{4}$/.test(value.deskId)) throw new Error("workspace event is invalid")
  if (typeof value.requestId !== "string" || !REQUEST_PATTERN.test(value.requestId)) throw new Error("workspace event is invalid")
  if (typeof value.command !== "string" || typeof value.actorRole !== "string" || typeof value.targetType !== "string" || typeof value.targetId !== "string") throw new Error("workspace event is invalid")
  if (typeof value.text !== "string" || typeof value.status !== "string" || typeof value.fictionalAt !== "string" || typeof value.receivedAt !== "string" || typeof value.recordedRevision !== "string") throw new Error("workspace event is invalid")
  if (!Array.isArray(value.evidenceIds) || value.evidenceIds.some((item) => typeof item !== "string")) throw new Error("workspace event is invalid")
  if (value.dueAt !== null && typeof value.dueAt !== "string") throw new Error("workspace event is invalid")
  return {
    eventId: String(value.eventId),
    seq,
    kind: "desk_recorded",
    deskId: value.deskId,
    requestId: value.requestId,
    command: value.command,
    actorRole: value.actorRole,
    targetType: value.targetType,
    targetId: value.targetId,
    text: value.text,
    evidenceIds: value.evidenceIds.slice(),
    status: value.status,
    fictionalAt: value.fictionalAt,
    receivedAt: value.receivedAt,
    recordedRevision: value.recordedRevision,
    dueAt: value.dueAt,
    source: "operator",
  }
}

function parseDecision(value: Record<string, unknown>, seq: number): DecisionEvent {
  if (value.fictionalSimulation !== true || value.derived !== true) throw new Error("workspace event is invalid")
  if (typeof value.actId !== "string" || typeof value.requestId !== "string" || !REQUEST_PATTERN.test(value.requestId)) throw new Error("workspace event is invalid")
  if (typeof value.action !== "string" || typeof value.actorRole !== "string" || typeof value.at !== "string" || !STAMP.test(value.at)) throw new Error("workspace event is invalid")
  if (!Array.isArray(value.evidenceIds) || value.evidenceIds.some((item) => typeof item !== "string")) throw new Error("workspace event is invalid")
  if (typeof value.targetType !== "string" || (value.targetId !== null && typeof value.targetId !== "string")) throw new Error("workspace event is invalid")
  if (value.outcome !== "applied" && value.outcome !== "refused") throw new Error("workspace event is invalid")
  if (typeof value.replay !== "boolean" || value.policyVersion !== POLICY_VERSION) throw new Error("workspace event is invalid")
  if (typeof value.receivedAt !== "string" || typeof value.refusalReason !== "string" || typeof value.expectedRevision !== "string") throw new Error("workspace event is invalid")
  const event: DecisionEvent = {
    eventId: stringField(value.eventId),
    seq,
    kind: "decision_recorded",
    actId: value.actId,
    requestId: value.requestId,
    action: value.action,
    actorRole: value.actorRole,
    at: value.at,
    evidenceIds: value.evidenceIds.slice(),
    targetType: value.targetType,
    targetId: value.targetId,
    fictionalSimulation: true,
    expectedRevision: value.expectedRevision,
    policyVersion: POLICY_VERSION,
    receivedAt: value.receivedAt,
    outcome: value.outcome,
    refusalReason: value.refusalReason,
    replay: value.replay,
    derived: true,
  }
  if (value.satisfactionOutcome !== undefined) {
    if (typeof value.satisfactionOutcome !== "string") throw new Error("workspace event is invalid")
    event.satisfactionOutcome = value.satisfactionOutcome
  }
  return event
}

function cutoffChoices(snapshot: SnapshotEvent): string[] {
  const clock = snapshot.files["clock.json"]
  if (!isRecord(clock)) return []
  const names = ["initialAssessmentAsOf", "progressReportAsOf", "closureAssessmentAsOf", "finalReportAsOf", "standingAsOf"]
  return names.filter((name) => typeof clock[name] === "string").map((name) => String(clock[name]))
}

function savedReportSummaries(journal: Journal): SavedReportSummary[] {
  return journal.events.filter((event): event is SavedReportEvent => event.kind === "saved_report").map((event) => ({
    reportId: event.reportId,
    reportType: event.reportType,
    cutoff: event.cutoff,
    sourceRevision: event.sourceRevision,
    generatedAt: event.generatedAt,
    status: event.status,
  }))
}

function filterSnapshotFiles(files: Record<string, unknown>, cutoff: string): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(files)) as Record<string, unknown>
  const limit = Date.parse(cutoff)
  const keep = (row: unknown) => {
    if (!isRecord(row) || typeof row.evidenceAvailableAt !== "string") return true
    return Date.parse(row.evidenceAvailableAt) <= limit
  }
  const lists: Array<[string, string]> = [
    ["status.json", "updates"],
    ["tags.json", "tags"],
    ["history.json", "records"],
    ["cases.json", "cases"],
    ["jira.json", "issues"],
    ["duplicates.json", "relationships"],
    ["contributions.json", "contributions"],
  ]
  for (const pair of lists) {
    const record = copy[pair[0]]
    const rows = isRecord(record) ? record[pair[1]] : undefined
    if (isRecord(record) && Array.isArray(rows)) record[pair[1]] = rows.filter(keep)
  }
  const conversation = copy["conversation.json"]
  if (isRecord(conversation) && Array.isArray(conversation.messages)) conversation.messages = conversation.messages.filter(keep)
  return copy
}

function parseSaved(value: Record<string, unknown>, seq: number): SavedReportEvent {
  const keys = ["eventId", "seq", "kind", "reportId", "requestId", "reportType", "workspaceId", "sourceRevision", "cutoff", "generatedAt", "policyVersion", "proposerId", "proposerVersion", "snapshotId", "content", "status", "derived"]
  for (const key of Object.keys(value)) {
    if (keys.indexOf(key) === -1) throw new Error("workspace event is invalid")
  }
  if (value.derived !== true) throw new Error("workspace event is invalid")
  if (value.status !== "draft" && value.status !== "simulated") throw new Error("workspace event is invalid")
  if (typeof value.reportId !== "string" || !/^rpt-[0-9]{4}$/.test(value.reportId)) throw new Error("workspace event is invalid")
  if (typeof value.reportType !== "string" || REPORT_TYPES.indexOf(value.reportType) === -1) throw new Error("workspace event is invalid")
  if (typeof value.requestId !== "string" || !REQUEST_PATTERN.test(value.requestId)) throw new Error("workspace event is invalid")
  if (typeof value.workspaceId !== "string" || typeof value.sourceRevision !== "string" || typeof value.cutoff !== "string" || typeof value.generatedAt !== "string") throw new Error("workspace event is invalid")
  if (typeof value.policyVersion !== "string" || typeof value.proposerId !== "string" || typeof value.proposerVersion !== "string" || typeof value.snapshotId !== "string" || typeof value.content !== "string") throw new Error("workspace event is invalid")
  return {
    eventId: String(value.eventId),
    seq,
    kind: "saved_report",
    reportId: value.reportId,
    requestId: value.requestId,
    reportType: value.reportType,
    workspaceId: value.workspaceId,
    sourceRevision: value.sourceRevision,
    cutoff: value.cutoff,
    generatedAt: value.generatedAt,
    policyVersion: value.policyVersion,
    proposerId: value.proposerId,
    proposerVersion: value.proposerVersion,
    snapshotId: value.snapshotId,
    content: value.content,
    status: value.status,
    derived: true,
  }
}

function engineView(journal: Journal, snapshot: SnapshotEvent, extraActs: ReplayAct[], cutoff = ""): { files: Record<string, unknown>; absent: string[] } {
  if (journal.mode !== "coordination") return { files: snapshot.files, absent: snapshot.absent }
  const limit = cutoff ? Date.parse(cutoff) : Number.POSITIVE_INFINITY
  const acts = replayActs(journal).concat(extraActs).filter((act) => Date.parse(act.at) <= limit)
  const includeGated = acts.some((act) => act.action === "identity_confirmation")
  const files: Record<string, unknown> = {}
  const absent = snapshot.absent.slice()
  for (const name of Object.keys(snapshot.files)) {
    if (!includeGated && gatedFile(name)) {
      if (absent.indexOf(name) === -1) absent.push(name)
      continue
    }
    files[name] = name === "acts.json" ? { acts: orderByTimeAndId(acts) } : snapshot.files[name]
  }
  files["acts.json"] = { acts: orderByTimeAndId(acts) }
  return { files, absent }
}

function replayActs(journal: Journal): ReplayAct[] {
  return orderByTimeAndId(journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded" && event.replay).map((event) => replayFromDecision(event)))
}

function replayFromDecision(event: DecisionEvent): ReplayAct {
  const act: ReplayAct = {
    actId: event.actId,
    action: event.action,
    actorRole: event.actorRole,
    at: event.at,
    evidenceIds: event.evidenceIds.slice(),
    fictionalSimulation: true,
    correctsActId: { state: "null" },
    targetId: event.targetId ? { state: "value", value: event.targetId } : { state: "null" },
    targetType: event.targetType,
  }
  if (event.satisfactionOutcome) act.satisfactionOutcome = event.satisfactionOutcome
  return act
}

function replayAct(actId: string, request: ActRequest, at: string): ReplayAct {
  const act: ReplayAct = {
    actId,
    action: request.action,
    actorRole: request.actorRole,
    at,
    evidenceIds: request.evidenceIds.slice(),
    fictionalSimulation: true,
    correctsActId: { state: "null" },
    targetId: request.targetId ? { state: "value", value: request.targetId } : { state: "null" },
    targetType: request.targetType,
  }
  if (request.satisfactionOutcome) act.satisfactionOutcome = request.satisfactionOutcome
  return act
}

function validateActRequest(request: ActRequest): void {
  if (!REQUEST_PATTERN.test(request.requestId)) throw new Error("request id is invalid")
  const roles = ALLOWED[request.action]
  if (!roles) throw new Error("act action is invalid")
  if (roles.indexOf(request.actorRole) === -1) throw new Error("act role is not allowed")
  if (!Array.isArray(request.evidenceIds) || request.evidenceIds.some((item) => typeof item !== "string" || item.length === 0)) throw new Error("act evidence is invalid")
  if (typeof request.targetType !== "string" || request.targetType.length === 0) throw new Error("act target is invalid")
  if (request.targetId !== null && typeof request.targetId !== "string") throw new Error("act target is invalid")
  if (request.satisfactionOutcome !== undefined && request.action !== "satisfaction_review") throw new Error("satisfaction outcome is only valid on a satisfaction review")
  if (request.satisfactionOutcome !== undefined && ["satisfied", "dissatisfied", "conditional_acceptance", "unknown"].indexOf(request.satisfactionOutcome) === -1) {
    throw new Error("satisfaction outcome is invalid")
  }
}

function sameRequest(event: DecisionEvent, request: ActRequest): boolean {
  const left = event.evidenceIds.slice().sort().join(",")
  const right = request.evidenceIds.slice().sort().join(",")
  return event.action === request.action && event.actorRole === request.actorRole && left === right && event.targetType === request.targetType && event.targetId === request.targetId && (event.satisfactionOutcome || "") === (request.satisfactionOutcome || "")
}

function identityApplied(journal: Journal): boolean {
  return journal.events.some((event) => event.kind === "decision_recorded" && event.replay && event.outcome === "applied" && event.action === "identity_confirmation")
}

function storedDecisions(journal: Journal): StoredDecision[] {
  return journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded").map((event) => ({
    action: event.action,
    actId: event.actId,
    at: event.at,
    outcome: event.outcome,
    replay: event.replay,
    targetType: event.targetType,
    targetId: event.targetId,
  }))
}

function clockFace(snapshot: SnapshotEvent): ClockFace {
  const clock = snapshot.files["clock.json"]
  if (!isRecord(clock)) throw new Error("workspace snapshot is invalid")
  return {
    activatedAt: stringField(clock.activatedAt),
    initialAssessmentAsOf: stringField(clock.initialAssessmentAsOf),
    progressReportAsOf: stringField(clock.progressReportAsOf),
    closureAssessmentAsOf: stringField(clock.closureAssessmentAsOf),
    finalReportAsOf: stringField(clock.finalReportAsOf),
    standingAsOf: typeof clock.standingAsOf === "string" ? clock.standingAsOf : "",
  }
}

function evidenceReady(snapshot: SnapshotEvent, evidenceIds: string[], identified: boolean): string {
  let ready = ""
  const conversation = snapshot.files["conversation.json"]
  const identity = snapshot.files["identity.json"]
  const clock = clockFace(snapshot)
  const times = new Map<string, string>()
  if (isRecord(conversation) && typeof conversation.conversationId === "string") {
    times.set(handoffIdFor(conversation.conversationId), clock.activatedAt)
    times.set("qualification-" + conversation.conversationId, clock.initialAssessmentAsOf)
    if (Array.isArray(conversation.messages)) {
      for (const message of conversation.messages) {
        if (isRecord(message) && typeof message.messageId === "string" && typeof message.evidenceAvailableAt === "string") times.set(message.messageId, message.evidenceAvailableAt)
      }
    }
  }
  if (isRecord(identity) && Array.isArray(identity.candidates)) {
    for (const candidate of identity.candidates) {
      if (isRecord(candidate) && typeof candidate.candidateId === "string" && typeof identity.evidenceAvailableAt === "string") times.set(candidate.candidateId, identity.evidenceAvailableAt)
    }
  }
  if (identified) collectRecordTimes(snapshot, times)
  for (const id of evidenceIds) {
    const stamp = times.get(id) || (identified ? clock.initialAssessmentAsOf : "")
    if (stamp && (!ready || Date.parse(stamp) > Date.parse(ready))) ready = stamp
  }
  return ready || clock.activatedAt
}

function collectRecordTimes(snapshot: SnapshotEvent, times: Map<string, string>): void {
  const groups = ["cases.json", "jira.json", "tags.json"]
  for (const name of groups) {
    const file = snapshot.files[name]
    if (!isRecord(file)) continue
    const rows = Array.isArray(file.cases) ? file.cases : Array.isArray(file.issues) ? file.issues : Array.isArray(file.tags) ? file.tags : []
    for (const row of rows) {
      if (!isRecord(row)) continue
      const id = typeof row.caseId === "string" ? row.caseId : typeof row.issueId === "string" ? row.issueId : typeof row.tagId === "string" ? row.tagId : ""
      if (id && typeof row.evidenceAvailableAt === "string") times.set(id, row.evidenceAvailableAt)
    }
  }
}

function assertOwnEvidence(root: string, workspaceId: string, snapshot: SnapshotEvent, request: ActRequest, identified: boolean): void {
  const visible = JSON.stringify(identified ? snapshot.files : ungatedFiles(snapshot))
  const gated = JSON.stringify(gatedFiles(snapshot))
  const conversation = snapshot.files["conversation.json"]
  const conversationId = isRecord(conversation) && typeof conversation.conversationId === "string" ? conversation.conversationId : ""
  const allowed = new Set<string>([handoffIdFor(conversationId), "qualification-" + conversationId])
  for (const evidenceId of request.evidenceIds.concat(request.targetId ? [request.targetId] : [])) {
    if (visible.indexOf(evidenceId) !== -1 || allowed.has(evidenceId)) continue
    if (!identified && (gated.indexOf(evidenceId) !== -1 || evidenceId.startsWith("SF-") || evidenceId.startsWith("JIRA-"))) throw new Error("act evidence is behind the identity gate")
    if (identified && /^[a-f0-9]{16}$/.test(evidenceId)) continue
    if (otherWorkspaceHas(root, workspaceId, evidenceId)) throw new Error("act evidence is outside this workspace")
    throw new Error("act evidence is invalid")
  }
}

function gatedFiles(snapshot: SnapshotEvent): Record<string, unknown> {
  const files: Record<string, unknown> = {}
  for (const name of Object.keys(snapshot.files)) {
    if (gatedFile(name)) files[name] = snapshot.files[name]
  }
  return files
}

function ungatedFiles(snapshot: SnapshotEvent): Record<string, unknown> {
  const files: Record<string, unknown> = {}
  for (const name of Object.keys(snapshot.files)) {
    if (!gatedFile(name)) files[name] = snapshot.files[name]
  }
  return files
}

function otherWorkspaceHas(root: string, workspaceId: string, evidenceId: string): boolean {
  const base = safeRoot(root)
  if (!fs.existsSync(base)) return false
  for (const name of fs.readdirSync(base)) {
    if (name === workspaceId || !ID_PATTERN.test(name)) continue
    const file = path.join(base, name, "workspace.json")
    if (!fs.existsSync(file)) continue
    if (fs.readFileSync(file, "utf8").indexOf(evidenceId) !== -1) return true
  }
  return false
}

function nextActId(journal: Journal): string {
  const count = journal.events.filter((event) => event.kind === "decision_recorded").length + 1
  return "act-" + String(count).padStart(4, "0")
}

function judgeAct(result: RunResult, actId: string, action: string): { outcome: "applied" | "refused"; reason: string; replay: boolean } {
  if (!result.ok) return { outcome: "refused", reason: result.errors.join(" "), replay: false }
  const auditPath = path.join(result.outDir, "audit.md")
  const applied = fs.existsSync(auditPath) && fs.readFileSync(auditPath, "utf8").indexOf(actId) !== -1
  if (applied) return { outcome: "applied", reason: "", replay: true }
  if (action === "closure") {
    const standing = fs.existsSync(path.join(result.outDir, "standing.md")) ? fs.readFileSync(path.join(result.outDir, "standing.md"), "utf8") : ""
    return { outcome: "refused", reason: closureReason(standing, result.stoppingPoint), replay: true }
  }
  if (action === "standing_determination") {
    return { outcome: "refused", reason: "standing was not applied", replay: false }
  }
  return { outcome: "refused", reason: "the engine did not apply this act", replay: false }
}

function closureReason(standing: string, stopping: string): string {
  const line = standing.split("\n").filter((item) => item.indexOf("is missing") !== -1 || item.indexOf("is outstanding") !== -1 || item.indexOf("is unknown") !== -1 || item.indexOf("not confirmed") !== -1)[0]
  return line ? line.replace(/^- /, "") : "closure stayed " + stopping
}

function actRejected(workspaceId: string, requestId: string): ActResult {
  return { ...rejected(workspaceId, "", "", "coordination"), actId: "", outcome: "", refusalReason: "", requestId, fictionalAt: "", receivedAt: "", idempotent: false }
}

function decisionViews(journal: Journal): ActivityPreview["decisions"] {
  return journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded").map((event) => ({
    actId: event.actId,
    requestId: event.requestId,
    action: event.action,
    actorRole: event.actorRole,
    at: event.at,
    receivedAt: event.receivedAt,
    outcome: event.outcome,
    refusalReason: event.refusalReason,
    replay: event.replay,
  }))
}

function activityView(journal: Journal, snapshot: SnapshotEvent, reports: Record<string, string>, state: Record<string, unknown>): { activities: Activity[]; handoffGenerated: boolean } {
  const conversation = snapshot.files["conversation.json"]
  const identity = snapshot.files["identity.json"]
  const conversationId = isRecord(conversation) && typeof conversation.conversationId === "string" ? conversation.conversationId : ""
  const messageIds = isRecord(conversation) && Array.isArray(conversation.messages)
    ? conversation.messages.filter((item) => isRecord(item) && typeof item.messageId === "string").map((item) => (item as { messageId: string }).messageId)
    : []
  const candidate = isRecord(identity) && Array.isArray(identity.candidates) ? identity.candidates.filter((item) => isRecord(item) && typeof item.candidateId === "string")[0] : null
  const candidateId = candidate && isRecord(candidate) && typeof candidate.candidateId === "string" ? candidate.candidateId : ""
  const decisions = journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded" && event.replay && event.outcome === "applied")
  const applied = (action: string) => decisions.some((event) => event.action === action)
  const identified = applied("identity_confirmation")
  const handoffText = reports["urgent-handoff.md"] || ""
  const lifecycle = isRecord(state.lifecycle) ? state.lifecycle : {}
  const quick = Array.isArray(state.escalationQuickWinIds) ? state.escalationQuickWinIds.filter((item) => typeof item === "string") as string[] : []
  const core = Array.isArray(state.coreInvestigationIds) ? state.coreInvestigationIds.filter((item) => typeof item === "string") as string[] : []
  const accepted = new Set(journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded" && event.outcome === "applied" && event.replay && event.targetId !== null).map((event) => event.targetId as string))
  const caseTargets = identified ? nullOwnerCases(snapshot).filter((item) => !accepted.has(item.id)) : []
  const actionTargets = identified ? quick.concat(core).filter((id) => !accepted.has(id)).map((id) => ({ id, targetType: "action", evidenceIds: [id] })) : []
  const leadId = ownerProposal("account_executive")
  const supportId = ownerProposal("technical_support")
  return {
    handoffGenerated: handoffText.indexOf("uses only conversation") !== -1,
    activities: applyClockCapacity(journal, snapshot, describeActivities({
      profileReady: snapshot.fixtureId !== "preliminary",
      activated: lifecycle.activation === "completed" || applied("manual_activation"),
      identified,
      formal: lifecycle.formal === "completed" || applied("formal_escalation_approval"),
      handoffWritten: handoffText.indexOf("uses only conversation") !== -1,
      handoffAccepted: applied("urgent_handoff_acceptance"),
      conversationId,
      messageIds,
      candidateId,
      qualificationId: "qualification-" + conversationId,
      handoffId: handoffIdFor(conversationId),
      reviews: ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].filter((name) => applied(name)),
      closureApplied: applied("closure"),
      standingApplied: applied("standing_determination"),
      caseTargets,
      actionTargets,
      leadTarget: identified && !applied("lead_acceptance") ? { id: leadId, targetType: "owner", evidenceIds: [leadId] } : null,
      supportTarget: identified && !applied("support_acceptance") ? { id: supportId, targetType: "owner", evidenceIds: [supportId] } : null,
    })),
  }
}

function applyClockCapacity(journal: Journal, snapshot: SnapshotEvent, activities: Activity[]): Activity[] {
  const clock = clockFace(snapshot)
  const decisions = storedDecisions(journal)
  const identified = identityApplied(journal)
  return activities.map((activity) => {
    if (!activity.available) return activity
    const identifiedForEvidence = identified && activity.action !== "identity_confirmation"
    if (activity.targets.length === 0) {
      return clockAccepts(activity.action, clock, decisions, evidenceReady(snapshot, [], identifiedForEvidence)) ? activity : exhaustedActivity(activity)
    }
    const fitting = activity.targets.filter((target) => clockAccepts(activity.action, clock, decisions, evidenceReady(snapshot, target.evidenceIds, identifiedForEvidence)))
    if (fitting.length === activity.targets.length) return activity
    if (fitting.length > 0) return { ...activity, targets: fitting }
    return exhaustedActivity(activity)
  })
}

function exhaustedActivity(activity: Activity): Activity {
  const reason = activity.action === "urgent_handoff_acceptance"
    ? "Urgent handoff generation is unchanged. Acceptance cannot be submitted because the fictional reporting window is full. A direct request is still refused by the server. Historical timestamps and reporting cutoffs are unchanged."
    : "This activity cannot be submitted because the fictional reporting window is full. A direct request is still refused by the server. Historical timestamps and reporting cutoffs are unchanged."
  return { ...activity, available: false, reason }
}

function clockAccepts(action: string, clock: ClockFace, decisions: StoredDecision[], evidenceAt: string): boolean {
  try {
    allocateFictionalTime(action, clock, decisions, evidenceAt)
    return true
  } catch (error) {
    return messageOf(error) !== "fictional clock has no room in this reporting window"
  }
}

function nullOwnerCases(snapshot: SnapshotEvent): Array<{ id: string; targetType: string; evidenceIds: string[] }> {
  const file = snapshot.files["cases.json"]
  if (!isRecord(file) || !Array.isArray(file.cases)) return []
  const targets = []
  for (const row of file.cases) {
    if (!isRecord(row) || typeof row.caseId !== "string" || row.scope !== "in_escalation" || !isRecord(row.owner) || row.owner.state !== "null") continue
    targets.push({ id: row.caseId, targetType: "case", evidenceIds: [row.caseId] })
  }
  return targets
}

function publicState(state: Record<string, unknown>, identified: boolean): Record<string, unknown> {
  if (identified) return state
  const hidden = JSON.stringify(state)
  if (hidden.indexOf("SF-") !== -1 || hidden.indexOf("JIRA-") !== -1) {
    return {
      stoppingPoint: state.stoppingPoint,
      lifecycle: state.lifecycle,
      fictional: state.fictional,
      operationalAssessment: state.operationalAssessment,
      closure: state.closure,
    }
  }
  return state
}

function publicReports(reports: Record<string, string>, identified: boolean): Record<string, string> {
  if (identified) return reports
  const files: Record<string, string> = {}
  for (const name of Object.keys(reports)) {
    if (name === "cases.md" || name === "jira.md" || name === "assessment.md" || name === "qualification.md") continue
    if (reports[name].indexOf("SF-") !== -1 || reports[name].indexOf("JIRA-") !== -1) continue
    files[name] = reports[name]
  }
  return files
}

function scopedAfterIdentity(journal: Journal, snapshot: SnapshotEvent, request: ActRequest, judged: { outcome: "applied" | "refused"; reason: string; replay: boolean }, act: ReplayAct, id: string): RunResult {
  const executed = runPrepared(journal, fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-act-")), id, "act-" + act.actId, [act])
  if (judged.outcome !== "applied" || request.action !== "identity_confirmation" || !snapshot.retrievals || snapshot.files["cases.json"] || snapshot.files["jira.json"]) return executed
  const accountId = accountFromSnapshot(snapshot, request.targetId)
  if (!accountId) return executed
  const grant = sealAppliedIdentity(id, accountId)
  const scoped = collectScoped(snapshot.fixtureId, { workspaceId: id, agencyId: journal.agencyId, accountId, grant }, messageIds(snapshot))
  const files: Record<string, unknown> = { ...snapshot.files }
  for (const name of Object.keys(scoped.files)) files[name] = scoped.files[name]
  pushEvent(journal, {
    kind: "source_snapshot",
    fixtureId: snapshot.fixtureId,
    files,
    absent: snapshot.absent.filter((name) => !files[name]),
    retrievals: scoped.retrievals,
  })
  return runPrepared(journal, fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-scoped-")), id, "act-scoped-" + act.actId, [act])
}

function initialRetrieval(datasetId: string, context: { workspaceId: string; agencyId: string }): { files: Record<string, unknown>; absent: string[]; retrievals: RetrievalRecord[] } {
  const root = datasetDirectory(datasetId)
  const conversation = retrieveConversation(root, context)
  const identity = retrieveIdentity(root, context)
  if (conversation.coverage === "unavailable" || conversation.coverage === "failed") throw new Error("conversation source is " + conversation.coverage)
  if (identity.coverage === "unavailable" || identity.coverage === "failed") throw new Error("identity source is " + identity.coverage)
  const clock = readControlFile(root, "clock.json")
  const windows = readControlFile(root, "windows.json")
  const manifest = readControlFile(root, "manifest.json")
  if (!clock.ok || !windows.ok || !manifest.ok) throw new Error("simulation control file is unavailable")
  return {
    files: {
      ...conversation.records,
      ...identity.records,
      "clock.json": clock.value,
      "windows.json": windows.value,
      "manifest.json": manifest.value,
      "acts.json": { acts: [] },
    },
    absent: ["cases.json", "jira.json", "tags.json", "duplicates.json", "status.json", "contributions.json", "history.json"],
    retrievals: [slimRetrieval(conversation), slimRetrieval(identity)],
  }
}

function collectScoped(datasetId: string, context: { workspaceId: string; agencyId: string; accountId: string; grant: AppliedGrant }, messages: string[]): { files: Record<string, unknown>; retrievals: RetrievalRecord[] } {
  const root = datasetDirectory(datasetId)
  const cases = retrieveCases(root, context)
  const issues = retrieveIssues(root, context)
  const related = retrieveRelated(root, context, messages.concat(cases.recordIds, issues.recordIds))
  return {
    files: { ...cases.records, ...issues.records, ...related.records },
    retrievals: [slimRetrieval(cases), slimRetrieval(issues), slimRetrieval(related)],
  }
}

function slimRetrieval(response: AdapterResponse): RetrievalRecord {
  return {
    source: response.source,
    operation: response.operation,
    snapshotId: response.snapshotId,
    agencyScope: response.agencyScope,
    coverage: response.coverage,
    recordIds: response.recordIds.slice(),
    excludedCount: response.excludedCount,
    missing: response.missing.slice(),
    validationFailures: response.validationFailures.slice(),
    evidenceAvailableAt: response.evidenceAvailableAt.slice(),
    retrievedAt: response.retrievedAt,
    provenance: response.provenance.slice(),
  }
}

function sourcePanels(journal: Journal): SourcePanel[] {
  const retrievals = journal.events.filter((event): event is SnapshotEvent => event.kind === "source_snapshot").flatMap((event) => event.retrievals || [])
  const latest = (operation: string) => retrievals.filter((item) => item.operation === operation).slice(-1)[0]
  const slack = latest("conversation")
  const lookup = latest("identity_lookup")
  const cases = latest("cases")
  const issues = latest("issues")
  return [panel("slack", slack, false), salesforcePanel(lookup, cases), panel("jira", issues, true)]
}

function salesforcePanel(lookup: RetrievalRecord | undefined, cases: RetrievalRecord | undefined): SourcePanel {
  if (!cases) {
    return {
      source: "salesforce",
      status: "not_retrieved",
      availability: lookup ? "Identity lookup completed. Case retrieval has not occurred." : "Retrieval has not occurred.",
      snapshotId: lookup ? lookup.snapshotId : "",
      recordCount: null,
      coverage: "not_retrieved",
      errors: [],
      missing: [],
      evidenceRefs: lookup ? lookup.recordIds.slice(0, 8) : [],
      excludedCount: 0,
    }
  }
  return panel("salesforce", cases, true)
}

function panel(source: SourcePanel["source"], item: RetrievalRecord | undefined, gated: boolean): SourcePanel {
  if (!item) {
    return { source, status: "not_retrieved", availability: gated ? "Retrieval has not occurred." : "Not retrieved.", snapshotId: "", recordCount: null, coverage: "not_retrieved", errors: [], missing: [], evidenceRefs: [], excludedCount: 0 }
  }
  const unavailable = item.coverage === "unavailable" || item.coverage === "failed"
  return {
    source,
    status: "retrieved",
    availability: item.coverage === "empty" ? "Confirmed empty result." : unavailable ? "Source unavailable." : "Retrieved.",
    snapshotId: item.snapshotId,
    recordCount: unavailable ? null : item.recordIds.length,
    coverage: item.coverage,
    errors: item.validationFailures.slice(),
    missing: item.missing.slice(),
    evidenceRefs: item.recordIds.slice(0, 8),
    excludedCount: item.excludedCount,
  }
}

function accountFromSnapshot(snapshot: SnapshotEvent, targetId: string | null): string {
  const identity = snapshot.files["identity.json"]
  if (!isRecord(identity) || !Array.isArray(identity.candidates) || !targetId) return ""
  const candidate = identity.candidates.filter((item) => isRecord(item) && item.candidateId === targetId)[0]
  if (!isRecord(candidate) || !isRecord(candidate.provisionalAccountId) || candidate.provisionalAccountId.state !== "value" || typeof candidate.provisionalAccountId.value !== "string") return ""
  return candidate.provisionalAccountId.value
}

function appliedIdentityTarget(journal: Journal): string {
  const applied = journal.events.filter((event): event is DecisionEvent => event.kind === "decision_recorded" && event.action === "identity_confirmation" && event.outcome === "applied" && event.replay)
  const event = applied[applied.length - 1]
  return event && event.targetId ? event.targetId : ""
}

function inScopeUpdates(snapshot: SnapshotEvent, updates: unknown[]): unknown[] {
  const kept = new Set(messageIds(snapshot).concat(rowIds(snapshot.files["cases.json"], "cases", "caseId"), rowIds(snapshot.files["jira.json"], "issues", "issueId")))
  return updates.filter((row) => isRecord(row) && typeof row.targetId === "string" && kept.has(row.targetId))
}

const LATER_TAGS = ["workaround_validated"]

function acceptedLaterTags(snapshot: SnapshotEvent, tags: unknown[]): unknown[] {
  const kept = new Set(messageIds(snapshot).concat(rowIds(snapshot.files["cases.json"], "cases", "caseId"), rowIds(snapshot.files["jira.json"], "issues", "issueId")))
  const current = snapshot.files["tags.json"]
  const existing = new Set(isRecord(current) && Array.isArray(current.tags) ? current.tags.filter((row) => isRecord(row) && typeof row.tagId === "string").map((row) => (row as { tagId: string }).tagId) : [])
  const accepted = []
  for (const row of tags) {
    if (!isRecord(row) || typeof row.tagId !== "string" || typeof row.targetId !== "string" || typeof row.tag !== "string") throw new Error("later evidence is invalid")
    if (LATER_TAGS.indexOf(row.tag) === -1) throw new Error("later evidence tag is not supported by the current rules")
    if (existing.has(row.tagId)) throw new Error("later evidence repeats a record")
    if (!kept.has(row.targetId)) continue
    accepted.push(row)
    existing.add(row.tagId)
  }
  if (tags.length > 0 && accepted.length === 0) throw new Error("later evidence is outside the confirmed agency")
  return accepted
}

export function rollbackToP3(root: string, workspaceId: string): { ok: boolean; errors: string[]; revision: string; preserved: string } {
  const empty = { ok: false, errors: [] as string[], revision: "", preserved: "" }
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      if (!fs.existsSync(file)) throw new Error("workspace is missing")
      const currentBytes = fs.readFileSync(file, "utf8")
      const current = JSON.parse(currentBytes) as { schema?: string }
      if (current.schema !== WORKSPACE_SCHEMA_P5) throw new Error("current journal is not the P5 workspace")
      const folder = path.dirname(file)
      const earlierFile = path.join(folder, "workspace.p3.json")
      if (!fs.existsSync(earlierFile)) throw new Error("earlier snapshot is not available")
      const earlierBytes = fs.readFileSync(earlierFile, "utf8")
      const earlier = JSON.parse(earlierBytes) as { schema?: string; revision?: string }
      if (earlier.schema !== WORKSPACE_SCHEMA) throw new Error("earlier snapshot is not a P3 journal")
      const preserved = path.join(folder, "workspace.p5.json")
      durableWrite(preserved, currentBytes)
      durableWrite(file, earlierBytes)
      return { ok: true, errors: [], revision: typeof earlier.revision === "string" ? earlier.revision : "", preserved: "workspace.p5.json" }
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function rollbackToP5(root: string, workspaceId: string): { ok: boolean; errors: string[]; revision: string; preserved: string } {
  const empty = { ok: false, errors: [] as string[], revision: "", preserved: "" }
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      if (!fs.existsSync(file)) throw new Error("workspace is missing")
      const currentBytes = fs.readFileSync(file, "utf8")
      const current = JSON.parse(currentBytes) as { schema?: string }
      if (current.schema !== WORKSPACE_SCHEMA_P6) throw new Error("current journal is not the P6 workspace")
      const folder = path.dirname(file)
      const earlierFile = path.join(folder, "workspace.before-p6.json")
      if (!fs.existsSync(earlierFile)) throw new Error("earlier snapshot is not available")
      const earlierBytes = fs.readFileSync(earlierFile, "utf8")
      const earlier = JSON.parse(earlierBytes) as { schema?: string; revision?: string }
      if (earlier.schema !== WORKSPACE_SCHEMA && earlier.schema !== WORKSPACE_SCHEMA_P5) throw new Error("earlier snapshot is not a previous journal")
      const preserved = path.join(folder, "workspace.p6.json")
      durableWrite(preserved, currentBytes)
      durableWrite(file, earlierBytes)
      return { ok: true, errors: [], revision: typeof earlier.revision === "string" ? earlier.revision : "", preserved: "workspace.p6.json" }
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function recoverPreservedP6(root: string, workspaceId: string): { ok: boolean; errors: string[]; revision: string } {
  const empty = { ok: false, errors: [] as string[], revision: "" }
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const preserved = path.join(path.dirname(file), "workspace.p6.json")
      if (!fs.existsSync(preserved)) throw new Error("preserved P6 journal is not available")
      const bytes = fs.readFileSync(preserved, "utf8")
      const parsed = JSON.parse(bytes) as { schema?: string; revision?: string }
      if (parsed.schema !== WORKSPACE_SCHEMA_P6) throw new Error("preserved journal is not a P6 workspace")
      durableWrite(file, bytes)
      return { ok: true, errors: [], revision: typeof parsed.revision === "string" ? parsed.revision : "" }
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function recoverPreservedP5(root: string, workspaceId: string): { ok: boolean; errors: string[]; revision: string } {
  const empty = { ok: false, errors: [] as string[], revision: "" }
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    return withLock(file, () => {
      const preserved = path.join(path.dirname(file), "workspace.p5.json")
      if (!fs.existsSync(preserved)) throw new Error("preserved P5 journal is not available")
      const bytes = fs.readFileSync(preserved, "utf8")
      const parsed = JSON.parse(bytes) as { schema?: string; revision?: string }
      if (parsed.schema !== WORKSPACE_SCHEMA_P5) throw new Error("preserved journal is not a P5 workspace")
      durableWrite(file, bytes)
      return { ok: true, errors: [], revision: typeof parsed.revision === "string" ? parsed.revision : "" }
    })
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

function rowIds(file: unknown, key: string, idKey: string): string[] {
  if (!isRecord(file) || !Array.isArray(file[key])) return []
  return file[key].filter((row) => isRecord(row) && typeof row[idKey] === "string").map((row) => (row as Record<string, string>)[idKey])
}

function messageIds(snapshot: SnapshotEvent): string[] {
  const conversation = snapshot.files["conversation.json"]
  if (!isRecord(conversation) || !Array.isArray(conversation.messages)) return []
  return conversation.messages.filter((item) => isRecord(item) && typeof item.messageId === "string").map((item) => (item as { messageId: string }).messageId)
}

function parseRetrievals(value: unknown): RetrievalRecord[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error("workspace snapshot is invalid")
  return value.map((item) => {
    if (!isRecord(item) || (item.source !== "slack" && item.source !== "salesforce" && item.source !== "jira")) throw new Error("workspace snapshot is invalid")
    if (typeof item.operation !== "string" || typeof item.snapshotId !== "string" || typeof item.coverage !== "string") throw new Error("workspace snapshot is invalid")
    if (!Array.isArray(item.recordIds) || !Array.isArray(item.missing) || !Array.isArray(item.validationFailures) || !Array.isArray(item.provenance)) throw new Error("workspace snapshot is invalid")
    return {
      source: item.source,
      operation: item.operation,
      snapshotId: item.snapshotId,
      agencyScope: typeof item.agencyScope === "string" ? item.agencyScope : "",
      coverage: item.coverage,
      recordIds: item.recordIds.filter((entry) => typeof entry === "string"),
      excludedCount: typeof item.excludedCount === "number" ? item.excludedCount : 0,
      missing: item.missing.filter((entry) => typeof entry === "string"),
      validationFailures: item.validationFailures.filter((entry) => typeof entry === "string"),
      evidenceAvailableAt: Array.isArray(item.evidenceAvailableAt) ? item.evidenceAvailableAt.filter((entry) => typeof entry === "string") : [],
      retrievedAt: typeof item.retrievedAt === "string" ? item.retrievedAt : "",
      provenance: item.provenance.filter((entry) => typeof entry === "string"),
    }
  })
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

function pushEvent(journal: Journal, event: Omit<SnapshotEvent, "eventId" | "seq"> | Omit<ReportEvent, "eventId" | "seq"> | Omit<ResumeEvent, "eventId" | "seq"> | Omit<DecisionEvent, "eventId" | "seq"> | Omit<DeskEvent, "eventId" | "seq"> | Omit<SavedReportEvent, "eventId" | "seq">): void {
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
  const folder = path.dirname(file)
  const keptP1 = path.join(folder, "workspace.p1.json")
  const keptP2 = path.join(folder, "workspace.p2.json")
  const keptP3 = path.join(folder, "workspace.p3.json")
  const keptP5 = path.join(folder, "workspace.p5.json")
  const keptBefore = path.join(folder, "workspace.before-p6.json")
  const next = journal.events.some((event) => event.kind === "saved_report") ? WORKSPACE_SCHEMA_P6 : journal.events.some((event) => event.kind === "desk_recorded") ? WORKSPACE_SCHEMA_P5 : WORKSPACE_SCHEMA
  if (journal.schema === WORKSPACE_SCHEMA_P1 && fs.existsSync(file) && !fs.existsSync(keptP1)) durableWrite(keptP1, fs.readFileSync(file, "utf8"))
  if (journal.schema === WORKSPACE_SCHEMA_P2 && fs.existsSync(file) && !fs.existsSync(keptP2)) durableWrite(keptP2, fs.readFileSync(file, "utf8"))
  if (next === WORKSPACE_SCHEMA_P5 && journal.schema !== WORKSPACE_SCHEMA_P5 && fs.existsSync(file) && !fs.existsSync(keptP3)) durableWrite(keptP3, fs.readFileSync(file, "utf8"))
  if (next === WORKSPACE_SCHEMA_P6 && journal.schema === WORKSPACE_SCHEMA && fs.existsSync(file) && !fs.existsSync(keptP3)) durableWrite(keptP3, fs.readFileSync(file, "utf8"))
  if (next === WORKSPACE_SCHEMA_P6 && journal.schema === WORKSPACE_SCHEMA_P5 && fs.existsSync(file) && !fs.existsSync(keptP5)) durableWrite(keptP5, fs.readFileSync(file, "utf8"))
  if (next === WORKSPACE_SCHEMA_P6 && journal.schema !== WORKSPACE_SCHEMA_P6 && fs.existsSync(file) && !fs.existsSync(keptBefore)) durableWrite(keptBefore, fs.readFileSync(file, "utf8"))
  journal.schema = next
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
