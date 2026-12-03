import { evaluateConditions, generateActions, generateOwners, recommendationLine } from "./classify"
import type { ActionProposal, CaseRow, ConditionResult, Envelope, JiraRow, OwnerProposal, TagRow } from "./model"
import { time } from "./validate"

export const DETERMINISTIC_PROPOSER_ID = "sentinel.deterministic"
export const DETERMINISTIC_PROPOSER_VERSION = "0.2.p4"
export const NO_RECOMMENDATION = "No recommendation — human determination required."
export const NOT_A_DECISION = "A proposal is not a confirmed decision."
export const ANALYSIS_LABEL = "Deterministic structured-evidence analysis. This is not AI-powered natural-language reasoning."

const CONDITION_NAMES = [
  "Recurring theme",
  "Dissatisfaction",
  "Renewal window",
  "Elevated coordination",
  "Incomplete documentation",
  "Open engineering item",
  "Only routine items",
]
const RECOMMENDATIONS = ["formal escalation", "standard support", "elevated coordination", NO_RECOMMENDATION]
const ROLES = ["account_executive", "csm", "pm", "initiating_stakeholder", "engineering_contact", "technical_support", "fictional_manager"]
const GOVERNANCE = new Set([
  "closure", "standing", "disposition", "formalapproval", "satisfaction", "confirmedowner",
  "engineeringacceptance", "outcome", "applied", "concerndisposition", "readiness", "decision", "ownerconfirmed",
])
const SYNTHETIC_EVIDENCE = new Set(["rule:technical-support-always"])

export interface ProposalMessage {
  messageId: string
  speakerRole: string
  evidenceAvailableAt: string
}

export interface ProposalInput {
  workspaceId: string
  agencyId: string
  cutoff: string
  cases: CaseRow[]
  issues: JiraRow[]
  tags: TagRow[]
  messages: ProposalMessage[]
  caseRetrieval: string
  jiraRetrieval: string
  jiraRead: boolean
}

export interface ProposalBundle {
  proposerId: string
  proposerVersion: string
  workspaceId: string
  agencyId: string
  cutoff: string
  conditions: ConditionResult[]
  actions: ActionProposal[]
  owners: OwnerProposal[]
  recommendation: string
  missing: string[]
  questions: string[]
  limitations: string[]
}

export interface ProposalLine {
  actionId: string
  sourceId: string
  severity: string
  impact: string
  evidenceIds: string[]
}

export interface IntelligenceView {
  proposerId: string
  proposerVersion: string
  cutoff: string
  mode: "deterministic_structured_evidence"
  recommendation: string
  conditions: ConditionResult[]
  quickWins: ProposalLine[]
  coreInvestigations: ProposalLine[]
  routineSupport: ProposalLine[]
  proposedResponsibilities: OwnerProposal[]
  missing: string[]
  questions: string[]
  limitations: string[]
  failures: string[]
  rejected: boolean
}

export interface ProposalDecision {
  ok: boolean
  rejected: boolean
  failures: string[]
  proposal: ProposalBundle
}

export type Proposer = (input: ProposalInput) => unknown

export function defaultProposer(input: ProposalInput): ProposalBundle {
  const visible = {
    cases: input.cases,
    issues: input.issues,
    tags: input.tags,
    caseRetrieval: input.caseRetrieval,
    jiraRetrieval: input.jiraRetrieval,
    jiraRead: input.jiraRead,
  }
  const conditions = evaluateConditions(visible, input.cutoff)
  const actions = generateActions(visible, input.cutoff)
  const owners = generateOwners(
    input.messages.filter((message) => time(message.evidenceAvailableAt) <= time(input.cutoff)),
    input.issues.filter((issue) => time(issue.evidenceAvailableAt) <= time(input.cutoff)),
  )
  const missing = conditions.filter((condition) => condition.result === "unknown").map((condition) => condition.name + " is unknown")
  if (input.caseRetrieval !== "complete") missing.push("case retrieval is not complete")
  if (!input.jiraRead || input.jiraRetrieval !== "complete") missing.push("jira retrieval is not complete")
  return {
    proposerId: DETERMINISTIC_PROPOSER_ID,
    proposerVersion: DETERMINISTIC_PROPOSER_VERSION,
    workspaceId: input.workspaceId,
    agencyId: input.agencyId,
    cutoff: input.cutoff,
    conditions,
    actions,
    owners,
    recommendation: recommendationLine(conditions),
    missing,
    questions: conditions.filter((condition) => condition.result === "unknown").map((condition) => "What evidence would establish " + condition.name + "?"),
    limitations: [ANALYSIS_LABEL, NOT_A_DECISION, "Gate 2 remains open."],
  }
}

export function decideProposal(proposer: Proposer | undefined, input: ProposalInput): ProposalDecision {
  try {
    return validateProposal((proposer || defaultProposer)(input), input)
  } catch (error) {
    return { ok: false, rejected: true, failures: ["proposer failed"], proposal: emptyProposal(input) }
  }
}

export function validateProposal(raw: unknown, input: ProposalInput): ProposalDecision {
  const failures: string[] = []
  if (!isRecord(raw)) return rejected(input, ["proposer output is malformed"])
  const governance = forbiddenKeys(raw)
  if (governance.length > 0) return rejected(input, ["proposer returned a governance field"])
  const allowed = ["proposerId", "proposerVersion", "workspaceId", "agencyId", "cutoff", "conditions", "actions", "owners", "recommendation", "missing", "questions", "limitations"]
  for (const key of Object.keys(raw)) {
    if (allowed.indexOf(key) === -1) failures.push("proposer field is not allowed")
  }
  if (raw.proposerId !== undefined && !token(raw.proposerId)) failures.push("proposer id is invalid")
  if (raw.proposerVersion !== undefined && !token(raw.proposerVersion)) failures.push("proposer version is invalid")
  if (raw.workspaceId !== input.workspaceId || raw.agencyId !== input.agencyId) failures.push("proposer scope does not match the workspace")
  if (raw.cutoff !== input.cutoff) failures.push("proposer cutoff does not match the assessment")
  const catalog = evidenceCatalog(input)
  const conditions = readConditions(raw.conditions, catalog, input.cutoff, failures)
  const actions = readActions(raw.actions, catalog, input.cutoff, failures)
  const owners = readOwners(raw.owners, catalog, input.cutoff, failures)
  if (!stringList(raw.missing) || !stringList(raw.questions) || !stringList(raw.limitations)) failures.push("proposer notes are invalid")
  if (typeof raw.recommendation !== "string" || RECOMMENDATIONS.indexOf(raw.recommendation) === -1) failures.push("recommendation is not allowed")
  if (typeof raw.recommendation === "string" && raw.recommendation !== recommendationLine(conditions)) failures.push("recommendation is not supported by the conditions")
  if (Array.isArray(raw.limitations) && raw.limitations.indexOf(NOT_A_DECISION) === -1) failures.push("proposal limitations are incomplete")
  const ids = actions.map((action) => action.actionId).concat(owners.map((owner) => owner.proposalId))
  if (new Set(ids).size !== ids.length) failures.push("proposal identifier is duplicated")
  if (failures.length > 0) return rejected(input, unique(failures))
  return {
    ok: true,
    rejected: false,
    failures: [],
    proposal: {
      proposerId: String(raw.proposerId || DETERMINISTIC_PROPOSER_ID),
      proposerVersion: String(raw.proposerVersion || DETERMINISTIC_PROPOSER_VERSION),
      workspaceId: input.workspaceId,
      agencyId: input.agencyId,
      cutoff: input.cutoff,
      conditions,
      actions,
      owners,
      recommendation: raw.recommendation as string,
      missing: (raw.missing as string[]).slice(),
      questions: (raw.questions as string[]).slice(),
      limitations: (raw.limitations as string[]).slice(),
    },
  }
}

export function withheldIntelligence(): IntelligenceView {
  return {
    proposerId: "none",
    proposerVersion: "none",
    cutoff: "",
    mode: "deterministic_structured_evidence",
    recommendation: NO_RECOMMENDATION,
    conditions: [],
    quickWins: [],
    coreInvestigations: [],
    routineSupport: [],
    proposedResponsibilities: [],
    missing: ["Salesforce cases and Jira issues have not been retrieved."],
    questions: [],
    limitations: [ANALYSIS_LABEL, NOT_A_DECISION],
    failures: [],
    rejected: false,
  }
}

export function intelligenceView(decision: ProposalDecision, cases: CaseRow[], issues: JiraRow[]): IntelligenceView {
  const proposal = decision.proposal
  const lines = proposal.actions.map((action) => lineFor(action, cases, issues))
  const routine = lines.filter((line, index) => routineAction(proposal.actions[index], cases))
  const quick = lines.filter((line, index) => !routineAction(proposal.actions[index], cases) && proposal.actions[index].track === "A")
  const core = lines.filter((line, index) => !routineAction(proposal.actions[index], cases) && proposal.actions[index].track === "B")
  return {
    proposerId: proposal.proposerId,
    proposerVersion: proposal.proposerVersion,
    cutoff: proposal.cutoff,
    mode: "deterministic_structured_evidence",
    recommendation: proposal.recommendation,
    conditions: proposal.conditions.map((condition) => ({ ...condition, evidenceIds: condition.evidenceIds.slice() })),
    quickWins: quick,
    coreInvestigations: core,
    routineSupport: routine,
    proposedResponsibilities: proposal.owners.map((owner) => ({ ...owner, evidenceIds: owner.evidenceIds.slice() })),
    missing: proposal.missing.slice(),
    questions: proposal.questions.slice(),
    limitations: proposal.limitations.slice(),
    failures: decision.failures.slice(),
    rejected: decision.rejected,
  }
}

function emptyProposal(input: ProposalInput): ProposalBundle {
  const conditions = CONDITION_NAMES.map((name) => ({ name, result: "unknown" as const, evidenceIds: [], reason: "proposer result was not used" }))
  return {
    proposerId: "none",
    proposerVersion: "none",
    workspaceId: input.workspaceId,
    agencyId: input.agencyId,
    cutoff: input.cutoff,
    conditions,
    actions: [],
    owners: [],
    recommendation: NO_RECOMMENDATION,
    missing: ["proposer result was not used"],
    questions: ["The proposer result was not used."],
    limitations: [ANALYSIS_LABEL, NOT_A_DECISION],
  }
}

function rejected(input: ProposalInput, failures: string[]): ProposalDecision {
  return { ok: false, rejected: true, failures: unique(failures), proposal: emptyProposal(input) }
}

function evidenceCatalog(input: ProposalInput): Map<string, string> {
  const catalog = new Map<string, string>()
  const add = (id: string, stamp: string) => {
    if (!catalog.has(id)) catalog.set(id, stamp)
  }
  for (const row of input.cases) add(row.caseId, row.evidenceAvailableAt)
  for (const row of input.issues) add(row.issueId, row.evidenceAvailableAt)
  for (const row of input.tags) add(row.tagId, row.evidenceAvailableAt)
  for (const row of input.messages) add(row.messageId, row.evidenceAvailableAt)
  return catalog
}

function readConditions(value: unknown, catalog: Map<string, string>, cutoff: string, failures: string[]): ConditionResult[] {
  if (!Array.isArray(value)) {
    failures.push("conditions are malformed")
    return []
  }
  const names = new Set<string>()
  const out: ConditionResult[] = []
  for (const item of value) {
    if (!isRecord(item) || forbiddenKeys(item).length > 0) {
      failures.push("condition is malformed")
      continue
    }
    if (CONDITION_NAMES.indexOf(String(item.name)) === -1 || (item.result !== "met" && item.result !== "not_met" && item.result !== "unknown")) {
      failures.push("condition is not allowed")
      continue
    }
    if (names.has(String(item.name))) failures.push("condition is duplicated")
    names.add(String(item.name))
    const evidenceIds = readEvidence(item.evidenceIds, catalog, cutoff, failures)
    if ((item.result === "met" || item.result === "not_met") && evidenceIds.length === 0) failures.push("condition has no evidence")
    if (typeof item.reason !== "string" || item.reason.length === 0 || item.reason.length > 200) failures.push("condition reason is invalid")
    out.push({ name: String(item.name), result: item.result, evidenceIds, reason: typeof item.reason === "string" ? item.reason : "" })
  }
  return out
}

function readActions(value: unknown, catalog: Map<string, string>, cutoff: string, failures: string[]): ActionProposal[] {
  if (!Array.isArray(value)) {
    failures.push("actions are malformed")
    return []
  }
  const out: ActionProposal[] = []
  for (const item of value) {
    if (!isRecord(item) || forbiddenKeys(item).length > 0) {
      failures.push("action is malformed")
      continue
    }
    const keys = ["actionId", "ruleId", "sourceType", "sourceId", "track", "severity", "complexity", "acceptanceCriteria", "evidenceIds"]
    if (Object.keys(item).some((key) => keys.indexOf(key) === -1)) failures.push("action field is not allowed")
    if (!identifier(item.actionId) || !label(item.ruleId)) failures.push("action id is invalid")
    if (item.sourceType !== "case" && item.sourceType !== "jira") failures.push("action source is not allowed")
    if (item.track !== "A" && item.track !== "B" && item.track !== "ordinary_support") failures.push("action track is not allowed")
    if (item.complexity !== "quick" && item.complexity !== "core") failures.push("action complexity is not allowed")
    if (typeof item.severity !== "string" || item.severity.length === 0 || item.severity.length > 40) failures.push("severity is invalid")
    if (typeof item.acceptanceCriteria !== "string" || item.acceptanceCriteria.length === 0 || item.acceptanceCriteria.length > 240) failures.push("acceptance criteria are invalid")
    const evidenceIds = readEvidence(item.evidenceIds, catalog, cutoff, failures)
    if (typeof item.sourceId !== "string" || !cited(item.sourceId, catalog, cutoff, failures)) failures.push("action source is outside the assessment")
    out.push({
      actionId: String(item.actionId || ""),
      ruleId: String(item.ruleId || ""),
      sourceType: String(item.sourceType || ""),
      sourceId: String(item.sourceId || ""),
      track: String(item.track || ""),
      severity: String(item.severity || "unknown"),
      complexity: String(item.complexity || ""),
      acceptanceCriteria: String(item.acceptanceCriteria || ""),
      evidenceIds,
    })
  }
  return out
}

function readOwners(value: unknown, catalog: Map<string, string>, cutoff: string, failures: string[]): OwnerProposal[] {
  if (!Array.isArray(value)) {
    failures.push("responsibilities are malformed")
    return []
  }
  const out: OwnerProposal[] = []
  for (const item of value) {
    if (!isRecord(item) || forbiddenKeys(item).length > 0) {
      failures.push("responsibility is malformed")
      continue
    }
    if (Object.keys(item).some((key) => ["proposalId", "role", "evidenceIds"].indexOf(key) === -1)) failures.push("responsibility field is not allowed")
    if (!identifier(item.proposalId) || ROLES.indexOf(String(item.role)) === -1) failures.push("responsibility is not allowed")
    out.push({ proposalId: String(item.proposalId || ""), role: String(item.role || ""), evidenceIds: readEvidence(item.evidenceIds, catalog, cutoff, failures) })
  }
  return out
}

function readEvidence(value: unknown, catalog: Map<string, string>, cutoff: string, failures: string[]): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    failures.push("evidence reference is invalid")
    return []
  }
  const ids: string[] = []
  for (const id of value as string[]) {
    if (cited(id, catalog, cutoff, failures)) ids.push(id)
  }
  return ids
}

function cited(id: string, catalog: Map<string, string>, cutoff: string, failures: string[]): boolean {
  if (SYNTHETIC_EVIDENCE.has(id)) return true
  const stamp = catalog.get(id)
  if (!stamp) {
    failures.push("evidence reference is outside the workspace")
    return false
  }
  if (time(stamp) > time(cutoff)) {
    failures.push("evidence reference is after the assessment cutoff")
    return false
  }
  return true
}

function lineFor(action: ActionProposal, cases: CaseRow[], issues: JiraRow[]): ProposalLine {
  const source = action.sourceType === "case" ? cases.find((row) => row.caseId === action.sourceId) : issues.find((row) => row.issueId === action.sourceId)
  return {
    actionId: action.actionId,
    sourceId: action.sourceId,
    severity: action.severity || "unknown",
    impact: action.sourceType === "case" ? envelopeText(source && "impact" in source ? source.impact : undefined) : "unknown",
    evidenceIds: action.evidenceIds.slice(),
  }
}

function envelopeText(value: Envelope | undefined): string {
  if (!value) return "unknown"
  if (value.state === "value") return value.value
  return value.state
}

function routineAction(action: ActionProposal, cases: CaseRow[]): boolean {
  if (action.track === "ordinary_support") return true
  if (action.sourceType !== "case") return false
  const row = cases.find((item) => item.caseId === action.sourceId)
  return Boolean(row && row.scope === "routine")
}

function forbiddenKeys(value: Record<string, unknown>): string[] {
  return Object.keys(value).filter((key) => GOVERNANCE.has(key.toLowerCase()))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function token(value: unknown): boolean {
  return typeof value === "string" && /^[a-z0-9._-]{1,80}$/.test(value)
}

function label(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(value)
}

function identifier(value: unknown): boolean {
  return typeof value === "string" && /^[a-z0-9]{8,64}$/.test(value)
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0 && item.length <= 200)
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values))
}
