import type { Act, ActionProposal, CaseRow, JiraRow, StatusRow, TagRow } from "./model"
import { time } from "./validate"

export type Disposition = "resolved" | "mitigated" | "transferred" | "outstanding" | "unknown"
export type Assessment = "supported" | "not_supported" | "unknown"
export type Satisfaction = "satisfied" | "dissatisfied" | "conditional_acceptance" | "unknown"

export interface Concern {
  id: string
  kind: "case" | "jira"
  disposition: Disposition
  reason: string
  evidenceIds: string[]
}

export interface Responsibility {
  duty: string
  role: string
  status: "proposed" | "confirmed" | "outstanding" | "not_proposed"
  evidenceIds: string[]
}

export interface EvidenceInput {
  accountId: string
  cases: CaseRow[]
  issues: JiraRow[]
  tags: TagRow[]
  statuses: StatusRow[]
  actions: ActionProposal[]
  applied: Act[]
  jiraRead: boolean
}

const SATISFACTION: Satisfaction[] = ["satisfied", "dissatisfied", "conditional_acceptance", "unknown"]

export function satisfactionOf(act: Act | undefined): Satisfaction {
  if (!act) return "unknown"
  const value = act.satisfactionOutcome
  if (!value) return "unknown"
  return (SATISFACTION.indexOf(value as Satisfaction) === -1 ? "unknown" : value) as Satisfaction
}

function byCutoff<T extends { evidenceAvailableAt: string }>(rows: T[], cutoff: string): T[] {
  return rows.filter((row) => time(row.evidenceAvailableAt) <= time(cutoff))
}

function actsUntil(acts: Act[], cutoff: string): Act[] {
  return acts.filter((act) => time(act.at) <= time(cutoff))
}

function classText(issue: JiraRow): string {
  return typeof issue.class === "string" ? issue.class : issue.class.state
}

function resolutionText(issue: JiraRow): string {
  return typeof issue.resolutionEvidence === "string" ? issue.resolutionEvidence : issue.resolutionEvidence.state
}

function tagsOn(tags: TagRow[], id: string, name: string, cutoff: string): TagRow[] {
  return byCutoff(tags, cutoff).filter((row) => row.targetId === id && row.tag === name)
}

function linkedIssues(issues: JiraRow[], caseRow: CaseRow): JiraRow[] {
  return issues.filter((issue) => issue.relatedIds.indexOf(caseRow.caseId) !== -1 || caseRow.relatedIds.indexOf(issue.issueId) !== -1)
}

function statusesOn(statuses: StatusRow[], ids: string[], cutoff: string): StatusRow[] {
  return byCutoff(statuses, cutoff).filter((row) => ids.indexOf(row.targetId) !== -1)
}

function dispositionOf(row: StatusRow): string {
  return row.disposition || "unspecified"
}

function mitigationStatus(statuses: StatusRow[], ids: string[], cutoff: string, tagTime: string): StatusRow[] {
  return statusesOn(statuses, ids, cutoff).filter((row) => {
    if (time(row.evidenceAvailableAt) < time(tagTime)) return false
    return dispositionOf(row) === "mitigation" || dispositionOf(row) === "unspecified"
  })
}

function concernForIssue(issue: JiraRow, input: EvidenceInput, cutoff: string): Concern | null {
  const klass = classText(issue)
  const openDefect = klass === "documented_bug" || klass === "suspected_bug"
  const unknownClass = klass === "unknown"
  if (!openDefect && !unknownClass) return null
  const evidence: string[] = [issue.issueId]
  if (unknownClass) {
    return { id: issue.issueId, kind: "jira", disposition: "unknown", reason: "class_unknown", evidenceIds: evidence }
  }
  const positive = tagsOn(input.tags, issue.issueId, "workaround_validated", cutoff)
  const negative = tagsOn(input.tags, issue.issueId, "workaround_not_validated", cutoff)
  for (const row of positive.concat(negative)) evidence.push(row.tagId)
  if (positive.length > 0 && negative.length > 0) {
    return { id: issue.issueId, kind: "jira", disposition: "unknown", reason: "conflicting_evidence", evidenceIds: evidence.sort() }
  }
  if (resolutionText(issue) === "cited") {
    return { id: issue.issueId, kind: "jira", disposition: "resolved", reason: "resolution_cited", evidenceIds: evidence.sort() }
  }
  const transfer = transferDisposition(issue.issueId, input, cutoff, evidence)
  if (transfer) return { id: issue.issueId, kind: "jira", disposition: "transferred", reason: "transfer_accepted", evidenceIds: transfer.sort() }
  if (positive.length > 0) {
    const support = mitigationStatus(input.statuses, [issue.issueId], cutoff, positive[0].evidenceAvailableAt)
    for (const row of support) evidence.push(row.updateId)
    if (support.length > 0) {
      return { id: issue.issueId, kind: "jira", disposition: "mitigated", reason: "workaround_validated_not_resolved", evidenceIds: evidence.sort() }
    }
  }
  const incomplete = tagsOn(input.tags, issue.issueId, "operational_transfer", cutoff)
  const reason = incomplete.length > 0 ? "transfer_tag_without_acceptance" : negative.length > 0 ? "workaround_not_validated" : "no_supporting_disposition"
  for (const row of incomplete) evidence.push(row.tagId)
  return { id: issue.issueId, kind: "jira", disposition: "outstanding", reason, evidenceIds: evidence.sort() }
}

function concernForCase(row: CaseRow, input: EvidenceInput, cutoff: string): Concern {
  const evidence: string[] = [row.caseId]
  const linked = linkedIssues(input.issues, row)
  const positive = tagsOn(input.tags, row.caseId, "workaround_validated", cutoff)
  const negative = tagsOn(input.tags, row.caseId, "workaround_not_validated", cutoff)
  for (const issue of linked) {
    for (const tag of tagsOn(input.tags, issue.issueId, "workaround_validated", cutoff)) positive.push(tag)
    for (const tag of tagsOn(input.tags, issue.issueId, "workaround_not_validated", cutoff)) negative.push(tag)
  }
  for (const tag of positive.concat(negative)) evidence.push(tag.tagId)
  if (positive.length > 0 && negative.length > 0) {
    return { id: row.caseId, kind: "case", disposition: "unknown", reason: "conflicting_evidence", evidenceIds: evidence.sort() }
  }
  const transfer = transferDisposition(row.caseId, input, cutoff, evidence)
  if (transfer) return { id: row.caseId, kind: "case", disposition: "transferred", reason: "transfer_accepted", evidenceIds: transfer.sort() }
  if (positive.length > 0) {
    const ids = [row.caseId].concat(linked.map((issue) => issue.issueId))
    const support = mitigationStatus(input.statuses, ids, cutoff, positive[0].evidenceAvailableAt)
    for (const status of support) evidence.push(status.updateId)
    if (support.length > 0) {
      return { id: row.caseId, kind: "case", disposition: "mitigated", reason: "workaround_holding", evidenceIds: evidence.sort() }
    }
  }
  const incomplete = tagsOn(input.tags, row.caseId, "operational_transfer", cutoff)
  const reason = incomplete.length > 0 ? "transfer_tag_without_acceptance" : negative.length > 0 ? "workaround_not_validated" : "no_supporting_disposition"
  for (const tag of incomplete) evidence.push(tag.tagId)
  return { id: row.caseId, kind: "case", disposition: "outstanding", reason, evidenceIds: evidence.sort() }
}

function transferDisposition(id: string, input: EvidenceInput, cutoff: string, evidence: string[]): string[] | null {
  const tags = tagsOn(input.tags, id, "operational_transfer", cutoff)
  if (tags.length === 0) return null
  const acceptance = actsUntil(input.applied, cutoff).find((act) => act.action === "transfer_acceptance" && act.targetId.state === "value" && act.targetId.value === id)
  const rationale = statusesOn(input.statuses, [id], cutoff).filter((row) => dispositionOf(row) === "transfer_rationale")
  if (!acceptance || rationale.length === 0) return null
  return evidence.concat(tags.map((row) => row.tagId), [acceptance.actId], rationale.map((row) => row.updateId))
}

export function concernsAt(input: EvidenceInput, cutoff: string): Concern[] {
  const concerns: Concern[] = []
  if (!input.jiraRead) {
    concerns.push({ id: "jira-unread", kind: "jira", disposition: "unknown", reason: "jira_not_read", evidenceIds: [] })
  }
  for (const row of input.cases) {
    if (row.accountId !== input.accountId) continue
    if (row.scope !== "in_escalation") continue
    if (time(row.evidenceAvailableAt) > time(cutoff)) continue
    concerns.push(concernForCase(row, input, cutoff))
  }
  for (const issue of input.issues) {
    if (issue.accountId !== input.accountId) continue
    if (time(issue.evidenceAvailableAt) > time(cutoff)) continue
    const concern = concernForIssue(issue, input, cutoff)
    if (concern) concerns.push(concern)
  }
  return concerns.sort((a, b) => a.id.localeCompare(b.id))
}

export function baseAssessment(concerns: Concern[]): Assessment {
  if (concerns.length === 0) return "unknown"
  if (concerns.some((row) => row.disposition === "outstanding")) return "not_supported"
  if (concerns.some((row) => row.reason === "conflicting_evidence" || row.disposition === "unknown")) return "unknown"
  return "supported"
}

function routineAction(action: ActionProposal, cases: CaseRow[]): boolean {
  if (action.track === "ordinary_support") return true
  if (action.sourceType !== "case") return false
  const row = cases.find((item) => item.caseId === action.sourceId)
  return Boolean(row && row.scope === "routine")
}

export function partitionActions(actions: ActionProposal[], cases: CaseRow[]): { routine: string[]; quick: string[]; core: string[] } {
  const routine: string[] = []
  const quick: string[] = []
  const core: string[] = []
  for (const action of actions) {
    if (routineAction(action, cases)) routine.push(action.actionId)
    else if (action.track === "A") quick.push(action.actionId)
    else if (action.track === "B") core.push(action.actionId)
  }
  return {
    routine: routine.sort(),
    quick: quick.sort(),
    core: core.sort(),
  }
}

export function responsibilitiesAt(input: EvidenceInput, cutoff: string): Responsibility[] {
  const acts = actsUntil(input.applied, cutoff)
  const support = acts.find((act) => act.action === "support_acceptance" && act.actorRole === "technical_support")
  const engineeringAcceptance = acts.filter((act) => act.action === "engineering_acceptance" && act.actorRole === "engineering_contact")
  const engineeringProposed = input.issues.some((issue) => issue.contactRole.state === "value" && issue.contactRole.value === "engineering_contact")
    || acts.some((act) => act.actorRole === "engineering_contact")
  const openDelivery = input.issues.some((issue) => (classText(issue) === "documented_bug" || classText(issue) === "suspected_bug") && resolutionText(issue) !== "cited")
  const deliveryConfirmed = input.issues.some((issue) => issue.deliveryCommitment === "confirmed") && engineeringAcceptance.length > 0
  return [
    {
      duty: "Technical Support coordination",
      role: "technical_support",
      status: support ? "confirmed" : "outstanding",
      evidenceIds: support ? [support.actId] : [],
    },
    {
      duty: "Engineering investigation and remediation",
      role: "engineering_contact",
      status: !engineeringProposed ? "not_proposed" : engineeringAcceptance.length > 0 ? "confirmed" : "outstanding",
      evidenceIds: engineeringAcceptance.map((act) => act.actId).sort(),
    },
    {
      duty: "Engineering delivery commitment",
      role: "engineering_contact",
      status: !openDelivery ? "not_proposed" : deliveryConfirmed ? "confirmed" : "outstanding",
      evidenceIds: [],
    },
  ]
}

export interface ClosureResult {
  decision: "applied" | "blocked" | "not_attempted"
  blockers: string[]
  exception: boolean
  satisfactionReviewRecorded: boolean
  satisfactionOutcome: Satisfaction
}

export function decideClosure(input: EvidenceInput, closureAct: Act | undefined, exceptionAct: Act | undefined, readinessCutoff: string): ClosureResult {
  if (!closureAct) {
    return { decision: "not_attempted", blockers: [], exception: false, satisfactionReviewRecorded: false, satisfactionOutcome: "unknown" }
  }
  const cutoff = closureAct.at
  const acts = actsUntil(input.applied, cutoff)
  const reviews = new Set(acts.filter((act) => time(act.at) > time(readinessCutoff)).map((act) => act.action))
  const satisfactionAct = acts.find((act) => act.action === "satisfaction_review")
  const named = satisfactionOf(satisfactionAct)
  const needed = named === "conditional_acceptance" ? "satisfaction_conditional" : named === "satisfied" ? "satisfaction_accepted" : ""
  const supported = needed !== "" && byCutoff(input.statuses, cutoff).some((row) => dispositionOf(row) === needed)
  const outcome = named === "dissatisfied" || named === "unknown" || !supported ? named === "dissatisfied" ? "dissatisfied" : "unknown" : named
  const concerns = concernsAt(input, cutoff)
  const waived = new Set(exceptionAct && time(exceptionAct.at) <= time(cutoff) ? exceptionAct.evidenceIds : [])
  const blockers: string[] = []
  if (!reviews.has("technical_disposition_review")) blockers.push("technical disposition review is missing")
  if (!reviews.has("satisfaction_review")) blockers.push("satisfaction review is missing")
  if (!reviews.has("stakeholder_agreement")) blockers.push("stakeholder agreement is missing")
  if (outcome === "unknown") blockers.push("satisfaction outcome is unknown")
  if (outcome === "dissatisfied") blockers.push("satisfaction outcome is dissatisfied")
  for (const concern of concerns) {
    if (concern.disposition === "resolved" || concern.disposition === "mitigated" || concern.disposition === "transferred") continue
    if (waived.has(concern.id)) continue
    blockers.push("concern " + concern.id + " is " + concern.disposition)
  }
  const support = acts.find((act) => act.action === "support_acceptance" && act.actorRole === "technical_support")
  if (!support) blockers.push("technical support coordination is not confirmed")
  for (const row of input.cases) {
    if (row.accountId !== input.accountId || row.scope !== "in_escalation" || row.owner.state !== "null") continue
    const accepted = acts.some((act) => (act.action === "ownership_acceptance" || act.action === "ownership_exception") && act.targetId.state === "value" && act.targetId.value === row.caseId)
    if (!accepted) blockers.push("null-owner case " + row.caseId + " has no acceptance")
  }
  const groups = partitionActions(input.actions, input.cases)
  for (const id of groups.quick.concat(groups.core)) {
    const accepted = acts.some((act) => (act.action === "ownership_acceptance" || act.action === "ownership_exception") && act.targetId.state === "value" && act.targetId.value === id)
    if (!accepted) blockers.push("escalation action " + id + " has no acceptance")
  }
  const openMitigated = concerns.filter((row) => row.kind === "jira" && (row.disposition === "mitigated" || row.disposition === "outstanding" || row.disposition === "unknown"))
  const residual = byCutoff(input.statuses, cutoff).some((row) => dispositionOf(row) === "ordinary_support_residual")
  if (openMitigated.length > 0 && !residual) blockers.push("open defect has no ordinary-support rationale")
  return {
    decision: blockers.length === 0 ? "applied" : "blocked",
    blockers,
    exception: Boolean(exceptionAct) && waived.size > 0,
    satisfactionReviewRecorded: Boolean(satisfactionAct),
    satisfactionOutcome: outcome,
  }
}

export function finalAssessment(input: EvidenceInput, cutoff: string, closure: ClosureResult): Assessment {
  const concerns = concernsAt(input, cutoff)
  const base = baseAssessment(concerns)
  if (base !== "supported") return base
  if (closure.satisfactionOutcome !== "satisfied" && closure.satisfactionOutcome !== "conditional_acceptance") return "not_supported"
  const duties = responsibilitiesAt(input, cutoff)
  const support = duties.find((row) => row.duty === "Technical Support coordination")
  if (!support || support.status !== "confirmed") return "not_supported"
  const residual = byCutoff(input.statuses, cutoff).some((row) => dispositionOf(row) === "ordinary_support_residual")
  const openDefect = concerns.some((row) => row.kind === "jira" && row.disposition === "mitigated")
  if (openDefect && !residual) return "not_supported"
  return "supported"
}
