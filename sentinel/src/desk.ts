import { neutralize, tripwire } from "./text"

export const DESK_COMMANDS = ["note", "task_status", "blocker", "address_blocker", "follow_up", "complete_follow_up"] as const
export const TASK_STATUSES = ["pending", "in_progress", "blocked", "completed"] as const
export const DESK_ROLES = ["initiating_stakeholder", "account_executive", "technical_support", "csm", "pm", "engineering_contact", "fictional_manager"]
export const DESK_LIMIT = "An operator record does not resolve a concern, confirm ownership, satisfy acceptance, or authorize closure."

export interface DeskEvent {
  eventId: string
  seq: number
  kind: "desk_recorded"
  deskId: string
  requestId: string
  command: string
  actorRole: string
  targetType: string
  targetId: string
  text: string
  evidenceIds: string[]
  status: string
  fictionalAt: string
  receivedAt: string
  recordedRevision: string
  dueAt: string | null
  source: "operator"
}

export interface DeskTask {
  id: string
  label: string
  category: "quick_win" | "core_investigation" | "routine_support" | "concern" | "engineering" | "commitment"
  categoryLabel: string
  status: "pending" | "in_progress" | "blocked" | "completed"
  sourceId: string
  evidenceIds: string[]
}

export interface DeskDuty {
  duty: string
  role: string
  proposed: boolean
  confirmed: boolean
  pending: boolean
  evidenceIds: string[]
}

export interface DeskNote {
  deskId: string
  actorRole: string
  targetType: string
  targetId: string
  text: string
  evidenceIds: string[]
  fictionalAt: string
  receivedAt: string
  recordedRevision: string
  source: "operator"
}

export interface DeskBlocker {
  deskId: string
  targetId: string
  targetType: string
  text: string
  role: string
  evidenceIds: string[]
  status: "open" | "addressed"
  fictionalAt: string
  receivedAt: string
}

export interface DeskFollowUp {
  deskId: string
  targetId: string
  targetType: string
  text: string
  role: string
  evidenceIds: string[]
  status: "open" | "completed"
  dueAt: string | null
  fictionalAt: string
  receivedAt: string
}

export interface DeskContribution {
  role: string
  activity: string
  target: string
  outcome: string
  evidenceIds: string[]
  at: string
  receivedAt: string
}

export interface DeskView {
  tasks: DeskTask[]
  responsibilities: DeskDuty[]
  notes: DeskNote[]
  blockers: DeskBlocker[]
  followUps: DeskFollowUp[]
  contributions: DeskContribution[]
  closureReadiness: string
  lifecycle: string
  limitation: string
}

export interface DeskRequest {
  expectedRevision: string
  requestId: string
  command: string
  actorRole: string
  targetType: string
  targetId: string
  text: string
  evidenceIds: string[]
  status: string
  dueAt: string | null
}

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/
const CATEGORY_LABELS: Record<DeskTask["category"], string> = {
  quick_win: "Quick win",
  core_investigation: "Core investigation",
  routine_support: "Routine support",
  concern: "Operational concern",
  engineering: "Engineering dependency",
  commitment: "Outstanding commitment",
}

export function emptyDesk(): DeskView {
  return {
    tasks: [],
    responsibilities: [],
    notes: [],
    blockers: [],
    followUps: [],
    contributions: [],
    closureReadiness: "",
    lifecycle: "",
    limitation: DESK_LIMIT,
  }
}

export function tasksFromState(state: Record<string, unknown> | null): DeskTask[] {
  if (!state) return []
  const tasks: DeskTask[] = []
  const intelligence = isRecord(state.intelligence) ? state.intelligence : {}
  const pushLine = (category: DeskTask["category"], rows: unknown) => {
    if (!Array.isArray(rows)) return
    for (const row of rows) {
      if (!isRecord(row) || typeof row.actionId !== "string") continue
      const sourceId = typeof row.sourceId === "string" ? row.sourceId : row.actionId
      tasks.push(seed(row.actionId, category, sourceId, arrayOf(row.evidenceIds)))
    }
  }
  pushLine("quick_win", intelligence.quickWins)
  pushLine("core_investigation", intelligence.coreInvestigations)
  pushLine("routine_support", intelligence.routineSupport)
  if (Array.isArray(state.concerns)) {
    for (const row of state.concerns) {
      if (!isRecord(row) || typeof row.id !== "string") continue
      const engineering = row.kind === "jira" || row.id.indexOf("JIRA-") === 0
      tasks.push(seed(row.id, engineering ? "engineering" : "concern", row.id, arrayOf(row.evidenceIds)))
    }
  }
  if (Array.isArray(state.responsibilities)) {
    for (const row of state.responsibilities) {
      if (!isRecord(row) || row.status !== "outstanding" || typeof row.duty !== "string") continue
      const role = typeof row.role === "string" ? row.role : "responsibility"
      tasks.push(seed("commitment-" + role, "commitment", role, arrayOf(row.evidenceIds)))
    }
  }
  return tasks
}

export function dutiesFromState(state: Record<string, unknown> | null): DeskDuty[] {
  if (!state) return []
  const proposedRoles = new Set<string>()
  const intelligence = isRecord(state.intelligence) ? state.intelligence : {}
  if (Array.isArray(intelligence.proposedResponsibilities)) {
    for (const row of intelligence.proposedResponsibilities) {
      if (isRecord(row) && typeof row.role === "string") proposedRoles.add(row.role)
    }
  }
  if (!Array.isArray(state.responsibilities)) return []
  return state.responsibilities.map((row) => {
    const record = isRecord(row) ? row : {}
    const role = typeof record.role === "string" ? record.role : ""
    const status = typeof record.status === "string" ? record.status : ""
    return {
      duty: typeof record.duty === "string" ? record.duty : role,
      role,
      proposed: proposedRoles.has(role) || status === "proposed" || status === "outstanding" || status === "confirmed",
      confirmed: status === "confirmed",
      pending: status === "outstanding" || status === "proposed",
      evidenceIds: arrayOf(record.evidenceIds),
    }
  })
}

export function applyTaskStatus(tasks: DeskTask[], events: DeskEvent[]): DeskTask[] {
  const status = new Map<string, DeskTask["status"]>()
  for (const event of events) {
    if (event.command !== "task_status") continue
    if (TASK_STATUSES.indexOf(event.status as DeskTask["status"]) === -1) continue
    status.set(event.targetId, event.status as DeskTask["status"])
  }
  return tasks.map((task) => ({ ...task, status: status.get(task.id) || "pending" }))
}

export function notesFrom(events: DeskEvent[]): DeskNote[] {
  return events.filter((event) => event.command === "note").map((event) => ({
    deskId: event.deskId,
    actorRole: event.actorRole,
    targetType: event.targetType,
    targetId: event.targetId,
    text: event.text,
    evidenceIds: event.evidenceIds.slice(),
    fictionalAt: event.fictionalAt,
    receivedAt: event.receivedAt,
    recordedRevision: event.recordedRevision,
    source: "operator",
  }))
}

export function blockersFrom(events: DeskEvent[]): DeskBlocker[] {
  const addressed = new Set(events.filter((event) => event.command === "address_blocker").map((event) => event.targetId))
  return events.filter((event) => event.command === "blocker").map((event) => ({
    deskId: event.deskId,
    targetId: event.targetId,
    targetType: event.targetType,
    text: event.text,
    role: event.actorRole,
    evidenceIds: event.evidenceIds.slice(),
    status: addressed.has(event.deskId) ? "addressed" : "open",
    fictionalAt: event.fictionalAt,
    receivedAt: event.receivedAt,
  }))
}

export function followUpsFrom(events: DeskEvent[]): DeskFollowUp[] {
  const completed = new Set(events.filter((event) => event.command === "complete_follow_up").map((event) => event.targetId))
  return events.filter((event) => event.command === "follow_up").map((event) => ({
    deskId: event.deskId,
    targetId: event.targetId,
    targetType: event.targetType,
    text: event.text,
    role: event.actorRole,
    evidenceIds: event.evidenceIds.slice(),
    status: completed.has(event.deskId) ? "completed" : "open",
    dueAt: event.dueAt,
    fictionalAt: event.fictionalAt,
    receivedAt: event.receivedAt,
  }))
}

export function contributionsFrom(events: DeskEvent[], decisions: Array<{ action: string; actorRole: string; targetId: string | null; outcome: string; evidenceIds?: string[]; at: string; receivedAt: string }>): DeskContribution[] {
  const rows: DeskContribution[] = []
  for (const decision of decisions) {
    rows.push({
      role: decision.actorRole,
      activity: decision.action,
      target: decision.targetId || "none",
      outcome: decision.outcome,
      evidenceIds: (decision.evidenceIds || []).slice(),
      at: decision.at,
      receivedAt: decision.receivedAt,
    })
  }
  for (const event of events) {
    rows.push({
      role: event.actorRole,
      activity: event.command,
      target: event.targetId,
      outcome: event.status || "recorded",
      evidenceIds: event.evidenceIds.slice(),
      at: event.fictionalAt,
      receivedAt: event.receivedAt,
    })
  }
  return rows
}

export function checkDeskRequest(request: DeskRequest, knownTargets: Set<string>, knownEvidence: Set<string>, events: DeskEvent[]): string | null {
  if (DESK_COMMANDS.indexOf(request.command as typeof DESK_COMMANDS[number]) === -1) return "desk command is not allowed"
  if (DESK_ROLES.indexOf(request.actorRole) === -1) return "desk role is not allowed"
  if (request.targetId.length === 0 || !knownTargets.has(request.targetId)) return "desk target is not in this workspace"
  if (request.evidenceIds.some((id) => !knownEvidence.has(id))) return "desk evidence is not in this workspace"
  if (request.command === "note" || request.command === "blocker" || request.command === "follow_up") {
    if (request.text.length < 1 || request.text.length > 400) return "desk text is invalid"
    tripwire(request.text)
  }
  if (request.command === "task_status" && TASK_STATUSES.indexOf(request.status as typeof TASK_STATUSES[number]) === -1) return "desk status is not allowed"
  if (request.command === "blocker" && request.evidenceIds.length === 0) return "desk evidence is not in this workspace"
  if (request.dueAt && !STAMP.test(request.dueAt)) return "desk due date is invalid"
  if (!request.dueAt && request.command !== "follow_up") {
    // due dates are optional and are never invented
  }
  if (request.command === "address_blocker") {
    const blocker = events.filter((event) => event.command === "blocker" && event.deskId === request.targetId)[0]
    if (!blocker) return "desk target is not in this workspace"
    if (events.some((event) => event.command === "address_blocker" && event.targetId === request.targetId)) return "blocker is already addressed"
  }
  if (request.command === "complete_follow_up") {
    const follow = events.filter((event) => event.command === "follow_up" && event.deskId === request.targetId)[0]
    if (!follow) return "desk target is not in this workspace"
    if (events.some((event) => event.command === "complete_follow_up" && event.targetId === request.targetId)) return "follow-up is already completed"
  }
  return null
}

export function neutralizeDeskText(value: string): string {
  return neutralize(value).slice(0, 400)
}

function seed(id: string, category: DeskTask["category"], sourceId: string, evidenceIds: string[]): DeskTask {
  return {
    id,
    label: CATEGORY_LABELS[category] + " " + sourceId,
    category,
    categoryLabel: CATEGORY_LABELS[category],
    status: "pending",
    sourceId,
    evidenceIds,
  }
}

function arrayOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item) => typeof item === "string")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}
