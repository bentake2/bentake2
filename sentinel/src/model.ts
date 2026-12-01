export class FixtureError extends Error {}

export type Envelope =
  | { state: "null" }
  | { state: "unknown" }
  | { state: "value"; value: string }
  | { state: "unresolved"; decisionId: string }

export const ROLES = [
  "account_executive",
  "csm",
  "technical_support",
  "engineering_contact",
  "fictional_manager",
  "initiating_stakeholder",
  "pm",
  "unknown",
] as const

export const UNRESOLVED_DECISIONS = [
  "MG-1",
  "MG-2",
  "MG-3",
  "MG-4",
  "MG-5",
  "MG-6",
  "MG-7",
  "MG-8",
  "MG-9",
  "MG-10",
  "MG-11",
  "MG-12",
  "MG-13",
  "MG-14",
  "MG-15",
  "O-001",
  "O-007",
  "SR-013",
]

export interface Message {
  messageId: string
  eventAt: string
  evidenceAvailableAt: string
  speakerRole: string
  text: string
  operationalUrgency: string | Envelope
}

export interface Conversation {
  conversationId: string
  referenceLabel: string
  messages: Message[]
}

export interface Candidate {
  candidateId: string
  label: string
  provisionalAccountId: Envelope
  relationship: string | Envelope
}

export interface IdentityFile {
  lookupId: string
  queryLabel: string
  evidenceAvailableAt: string
  candidates: Candidate[]
}

export interface CaseRow {
  caseId: string
  accountId: string
  status: string | Envelope
  owner: Envelope
  eventAt: string
  evidenceAvailableAt: string
  lastNoteAt: Envelope
  noteText: Envelope
  impact: Envelope
  troubleshooting: string | Envelope
  relatedIds: string[]
  site: Envelope
  symptomWindow: Envelope
  scope: string | Envelope
  severity: string | Envelope
}

export interface CaseFile {
  retrievalScope: string | Envelope
  cases: CaseRow[]
}

export interface JiraRow {
  issueId: string
  accountId: string
  summary: string
  class: string | Envelope
  workaroundText: Envelope
  deliveryDate: Envelope
  deliveryCommitment: string | Envelope
  resolutionEvidence: string | Envelope
  contactRole: Envelope
  relatedIds: string[]
  eventAt: string
  evidenceAvailableAt: string
  severity: string | Envelope
}

export interface JiraFile {
  retrievalScope: string | Envelope
  issues: JiraRow[]
}

export interface TagRow {
  tagId: string
  targetType: string
  targetId: string
  tag: string
  appliedBy: string
  eventAt: string
  evidenceAvailableAt: string
}

export interface DuplicateRow {
  relationshipId: string
  leftId: string
  rightId: string
  basis: string
  ruleId: Envelope
  eventAt: string
  evidenceAvailableAt: string
}

export interface StatusRow {
  updateId: string
  targetType: string
  targetId: string
  eventAt: string
  evidenceAvailableAt: string
  statement: string
  deliveryDate: Envelope
  authorRole: string
  disposition?: string
}

export interface ContributionRow {
  contributionId: string
  eventAt: string
  evidenceAvailableAt: string
  actorRole: string
  role: string
  action: string
  decision: Envelope
  outcome: Envelope
  sourceId: string
}

export interface HistoryRow {
  historyId: string
  kind: string
  formalApprovalAt: Envelope
  eventAt: string
  evidenceAvailableAt: string
  theme: string
  citation: string
  coverageNote: string | Envelope
}

export interface Act {
  actId: string
  action: string
  actorRole: string
  at: string
  evidenceIds: string[]
  fictionalSimulation: boolean
  correctsActId: Envelope
  targetId: Envelope
  targetType: string
  satisfactionOutcome?: string
}

export interface Clock {
  activatedAt: string
  initialAssessmentAsOf: string
  progressReportAsOf: string
  closureAssessmentAsOf: string
  finalReportAsOf: string
  standingAsOf?: string
}

export interface WindowRow {
  windowId: string
  label: string
  productionCountingConvention: Envelope
  startExclusive: string
  endInclusive: string
  coverage: string | Envelope
}

export interface ActionProposal {
  actionId: string
  ruleId: string
  sourceType: string
  sourceId: string
  track: string
  severity: string
  complexity: string
  acceptanceCriteria: string
  evidenceIds: string[]
}

export interface OwnerProposal {
  proposalId: string
  role: string
  evidenceIds: string[]
}

export interface ConditionResult {
  name: string
  result: "met" | "not_met" | "unknown"
  evidenceIds: string[]
  reason: string
}
