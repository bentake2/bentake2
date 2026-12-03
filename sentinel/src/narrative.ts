import type { Assessment, ClosureResult, Concern, Responsibility } from "./concerns"
import type {
  Act,
  ActionProposal,
  CaseRow,
  ConditionResult,
  Conversation,
  Clock,
  ContributionRow,
  DuplicateRow,
  HistoryRow,
  IdentityFile,
  JiraRow,
  OwnerProposal,
  StatusRow,
  TagRow,
  WindowRow,
} from "./model"
import { bullet, envText } from "./render"
import { time } from "./validate"

export interface ReportFacts {
  banner: string
  conversation: Conversation
  clock: Clock
  windows: WindowRow[]
  identity: IdentityFile | null
  cases: CaseRow[]
  issues: JiraRow[]
  tags: TagRow[]
  duplicates: DuplicateRow[]
  statuses: StatusRow[]
  contributions: ContributionRow[]
  history: HistoryRow[]
  actions: ActionProposal[]
  owners: OwnerProposal[]
  conditions: ConditionResult[]
  recommendation: string
  applied: Act[]
  formal: boolean
  closed: boolean
  standing: boolean
  accountId: string
  qualificationId: string
  concerns?: Concern[]
  readinessConcerns?: Concern[]
  responsibilities?: Responsibility[]
  closureDecision?: ClosureResult
  operationalAssessment?: Assessment
  refused?: Act[]
  actionGroups?: { routine: string[]; quick: string[]; core: string[] }
}

const ROLE: Record<string, string> = {
  account_executive: "Account Executive",
  csm: "CSM",
  technical_support: "Technical Support",
  engineering_contact: "Engineering",
  fictional_manager: "Fictional manager",
  initiating_stakeholder: "Initiating stakeholder",
  pm: "PM",
  unknown: "Unknown",
}

function roleLabel(role: string): string {
  return ROLE[role] || role
}

function targetOf(act: Act): string {
  return act.targetId.state === "value" ? act.targetId.value : "none"
}

function until(rows: { at?: string; evidenceAvailableAt?: string }[], cutoff: string, field: "at" | "evidenceAvailableAt"): typeof rows {
  return rows.filter((row) => {
    const stamp = row[field]
    return stamp ? time(stamp) <= time(cutoff) : false
  })
}

function actsUntil(acts: Act[], cutoff: string): Act[] {
  return acts.filter((act) => time(act.at) <= time(cutoff)).slice().sort((a, b) => time(a.at) - time(b.at) || a.actId.localeCompare(b.actId))
}

function byCutoff<T extends { evidenceAvailableAt: string }>(rows: T[], cutoff: string): T[] {
  return rows.filter((row) => time(row.evidenceAvailableAt) <= time(cutoff))
}

function validationState(facts: ReportFacts, cutoff: string): { state: "validated" | "not_validated" | "unknown" | "conflict"; evidence: string[] } {
  const rows = facts.tags.filter((row) => time(row.evidenceAvailableAt) <= time(cutoff) && (row.tag === "workaround_validated" || row.tag === "workaround_not_validated"))
  const positive = rows.filter((row) => row.tag === "workaround_validated")
  const negative = rows.filter((row) => row.tag === "workaround_not_validated")
  if (positive.length > 0 && negative.length > 0) return { state: "conflict", evidence: rows.map((row) => row.tagId).sort() }
  if (positive.length > 0) return { state: "validated", evidence: positive.map((row) => row.tagId).sort() }
  if (negative.length > 0) return { state: "not_validated", evidence: negative.map((row) => row.tagId).sort() }
  return { state: "unknown", evidence: [] }
}

function openDefects(facts: ReportFacts): JiraRow[] {
  return facts.issues.filter((row) => (row.class === "documented_bug" || row.class === "suspected_bug") && row.resolutionEvidence !== "cited")
}

function defectOwnership(facts: ReportFacts, cutoff: string): { accepted: boolean; evidence: string[] } {
  const defects = openDefects(facts)
  const acts = actsUntil(facts.applied, cutoff)
  const evidence: string[] = []
  if (defects.length === 0) return { accepted: false, evidence }
  for (const defect of defects) {
    const action = facts.actions.find((item) => item.sourceId === defect.issueId && item.ruleId === "RULE-B-DEFECT")
    const hit = action ? accepted(acts, action.actionId) : undefined
    if (!hit) return { accepted: false, evidence }
    evidence.push(hit.actId)
  }
  return { accepted: true, evidence: evidence.sort() }
}

function validationSentence(state: { state: string; evidence: string[] }): string {
  const evidence = state.evidence.length > 0 ? state.evidence.join(", ") : "none"
  if (state.state === "validated") return "Workaround validation: validated (" + evidence + ", tag workaround_validated). A validated workaround is not a resolution."
  if (state.state === "not_validated") return "Workaround validation: not validated (" + evidence + ", tag workaround_not_validated)."
  if (state.state === "conflict") return "Workaround validation: unknown, because validated and not-validated tags both apply (" + evidence + ")."
  return "Workaround validation: unknown. No structured validation tag was available at this cutoff."
}

function condition(facts: ReportFacts, name: string): ConditionResult | undefined {
  return facts.conditions.find((item) => item.name === name)
}

function sourceText(action: ActionProposal, facts: ReportFacts): string {
  if (action.sourceType === "case") {
    const row = facts.cases.find((item) => item.caseId === action.sourceId)
    return row ? envText(row.impact) : action.sourceId
  }
  const issue = facts.issues.find((item) => item.issueId === action.sourceId)
  return issue ? envText(issue.summary) : action.sourceId
}

export function actionTitle(action: ActionProposal, facts: ReportFacts): string {
  const subject = sourceText(action, facts)
  if (action.ruleId === "RULE-A-DOC") return "Fill the documentation gap: " + subject
  if (action.ruleId === "RULE-A-WORKAROUND") return "Validate the workaround: " + subject
  if (action.ruleId === "RULE-ORDINARY") return "Keep on ordinary support: " + subject
  if (action.ruleId === "RULE-B-DEFECT") return "Track the open defect: " + subject
  if (action.ruleId === "RULE-B-DEPENDENCY") return "Name the dependency: " + subject
  return action.ruleId + ": " + subject
}

function accepted(acts: Act[], id: string): Act | undefined {
  return acts.find((act) => (act.action === "ownership_acceptance" || act.action === "ownership_exception") && targetOf(act) === id)
}

function duty(role: string): string {
  if (role === "technical_support") return "Technical Support is always proposed for the urgent handoff and for follow-up on generated actions."
  if (role === "account_executive") return "Coordinate the agency relationship named in the thread."
  if (role === "csm") return "Address customer satisfaction only where a message or a simulated act names the CSM role."
  if (role === "pm") return "Follow the item named by the PM in the thread."
  if (role === "engineering_contact") return "Report status for the engineering issue that names this contact."
  if (role === "initiating_stakeholder") return "The stakeholder who raised the concern in the thread."
  if (role === "fictional_manager") return "Record simulated management acts. Production authority is unresolved (O-001)."
  return "No further responsibility is recorded for this role."
}

function confirmation(role: string, facts: ReportFacts, acts: Act[]): string {
  const proposal = facts.owners.find((owner) => owner.role === role)
  if (!proposal) return "Not a proposed owner."
  const hit = acts.find((act) => (act.action === "lead_acceptance" || act.action === "support_acceptance") && targetOf(act) === proposal.proposalId)
  if (!hit) return "Proposed, not confirmed."
  return "Accepted in the simulation at " + hit.at + " by " + roleLabel(hit.actorRole) + ". The act did not write a source record."
}

function caseGroups(cases: CaseRow[]): { escalation: CaseRow[]; routine: CaseRow[]; other: CaseRow[] } {
  return {
    escalation: cases.filter((row) => row.scope === "in_escalation"),
    routine: cases.filter((row) => row.scope === "routine"),
    other: cases.filter((row) => row.scope !== "in_escalation" && row.scope !== "routine"),
  }
}

function caseLine(row: CaseRow): string {
  return row.caseId + " (" + envText(row.scope) + ", " + envText(row.severity) + "): " + envText(row.impact) + " Note: " + envText(row.noteText) + " Owner on the source record: " + envText(row.owner) + ". Troubleshooting: " + envText(row.troubleshooting) + "."
}

function issueLine(row: JiraRow): string {
  return row.issueId + ": " + envText(row.summary) + " Class " + envText(row.class) + ". Delivery " + envText(row.deliveryDate) + ". Commitment " + envText(row.deliveryCommitment) + ". Resolution " + envText(row.resolutionEvidence) + ". A delivery date is not a resolution. Related: " + (row.relatedIds.join(", ") || "none") + "."
}

export function assessmentBody(facts: ReportFacts): string[] {
  const cutoff = facts.clock.initialAssessmentAsOf
  const cases = byCutoff(facts.cases, cutoff)
  const issues = byCutoff(facts.issues, cutoff)
  const groups = caseGroups(cases)
  const messages = facts.conversation.messages.filter((row) => time(row.evidenceAvailableAt) <= time(cutoff))
  const operational = messages.filter((row) => row.operationalUrgency === "operational")
  const identity = facts.identity
  const sole = identity && identity.candidates.length === 1 ? identity.candidates[0] : null
  const missing = facts.conditions.filter((item) => item.result === "unknown")
  const met = facts.conditions.filter((item) => item.result === "met")
  const conflicts = facts.conditions.filter((item) => item.reason === "conflicting evidence")
  const renewal = condition(facts, "Renewal window")
  return [
    facts.banner,
    "",
    "Cutoff " + cutoff + ". Activation " + facts.clock.activatedAt + " is a different clock.",
    "",
    "## Agency identity",
    "",
    sole
      ? "Confirmed label: " + sole.label + ". Account " + (facts.accountId || envText(sole.provisionalAccountId)) + ". Relationship: " + envText(sole.relationship) + "."
      : "Agency identity is not a single confirmed candidate.",
    "",
    "## Escalation reason",
    "",
    operational.length === 0
      ? "No operational message was available at this cutoff."
      : operational.map((row) => row.messageId + " (" + roleLabel(row.speakerRole) + "): " + envText(row.text)).join(" "),
    "Recommendation from the checklist: " + facts.recommendation + ". The production decider is unresolved (O-001).",
    "",
    "## Customer concerns",
    "",
    ...bullet(operational.map((row) => envText(row.text))),
    condition(facts, "Dissatisfaction")?.result === "met"
      ? "Dissatisfaction is an explicit tag, not a paraphrase."
      : "Dissatisfaction is " + (condition(facts, "Dissatisfaction")?.result || "unknown") + ".",
    "",
    "## Operational impact",
    "",
    groups.escalation.length === 0 ? "No in-escalation case was visible." : groups.escalation.map(caseLine).join("\n"),
    "",
    "## Routine cases",
    "",
    "These are separate from the escalation concerns.",
    "",
    groups.routine.length === 0 ? "No routine case was visible." : groups.routine.map(caseLine).join("\n"),
    groups.other.length === 0 ? "" : groups.other.map(caseLine).join("\n"),
    "",
    "## Business impact",
    "",
    renewal?.result === "met"
      ? "A renewal-window tag is present. The thread is the only description of timing. No revenue or cost figure is in the source."
      : "Business impact beyond the case notes is " + (renewal?.result || "unknown") + ". No revenue or cost figure is in the source.",
    "",
    "## Salesforce case summary",
    "",
    cases.length + " case" + (cases.length === 1 ? "" : "s") + " visible. " + groups.escalation.length + " in escalation, " + groups.routine.length + " routine.",
    "",
    ...bullet(cases.map(caseLine)),
    "",
    "## Related engineering issues",
    "",
    issues.length === 0 ? "No engineering issue was visible. If the Jira file was not read, the dependency is unknown." : issues.map(issueLine).join("\n"),
    "",
    "## Confirmed facts",
    "",
    met.length === 0 ? "No checklist condition is met." : met.map((item) => item.name + " is met (" + item.reason + "; " + (item.evidenceIds.join(", ") || "no evidence id") + ").").join(" "),
    "",
    "## Hypotheses",
    "",
    "No hypothesis is recorded. Cause: unknown unless a record states it.",
    "",
    "## Missing information",
    "",
    ...bullet([
      ...missing.map((item) => item.name + " is unknown (" + item.reason + ")."),
      ...cases.filter((row) => row.owner.state === "null").map((row) => row.caseId + " has no owner on the source record."),
      ...cases.filter((row) => row.troubleshooting === "empty" || (typeof row.troubleshooting !== "string")).map((row) => row.caseId + " troubleshooting is " + envText(row.troubleshooting) + "."),
      ...issues.filter((row) => row.deliveryDate.state !== "value").map((row) => row.issueId + " delivery date is " + envText(row.deliveryDate) + "."),
      ...issues.filter((row) => typeof row.class !== "string").map((row) => row.issueId + " class is " + envText(row.class) + "."),
    ]),
    missing.length === 0 && cases.every((row) => row.owner.state === "value") ? "No missing checklist item was detected. Unknown source fields above still stand." : "",
    "",
    "## Conflicting information",
    "",
    conflicts.length === 0 ? "No checklist condition has both a positive and a negative tag." : conflicts.map((item) => item.name + " conflicts (" + item.evidenceIds.join(", ") + ").").join(" "),
    facts.duplicates.length === 0
      ? "No duplicate relationship was kept."
      : "Duplicate records kept: " + facts.duplicates.map((row) => row.relationshipId + " links " + row.leftId + " and " + row.rightId + " (" + row.basis + ").").join(" ") + " A duplicate is one incident recorded more than once, not a second impact.",
    ...messages.filter((row) => row.operationalUrgency !== "operational").map((row) => row.messageId + " is quoted and is not an operational finding: " + envText(row.text)),
    "",
    "## Recommended next steps",
    "",
    "These are proposals. They are not approvals.",
    "",
    ...bullet(facts.actions.map((action) => actionTitle(action, facts) + " (id " + action.actionId + ").")),
    facts.actions.length === 0 ? "No action was generated from the records visible at this cutoff." : "",
    "",
    "## Conditions",
    "",
  ]
}

export function ownershipBody(facts: ReportFacts): string[] {
  const progressActs = actsUntil(facts.applied, facts.clock.progressReportAsOf)
  const finalActs = actsUntil(facts.applied, facts.clock.finalReportAsOf)
  const roles = new Set<string>(facts.owners.map((owner) => owner.role))
  for (const act of finalActs) roles.add(act.actorRole)
  const ordered = Array.from(roles).sort()
  const outstanding = facts.actions.filter((action) => !accepted(progressActs, action.actionId))
  const later = facts.actions.filter((action) => !accepted(progressActs, action.actionId) && accepted(finalActs, action.actionId))
  const nullCases = facts.cases.filter((row) => row.owner.state === "null")
  return [
    facts.banner,
    "",
    "Technical Support is an explicit proposal. Confirmation is a separate fictional act and does not write the case.",
    "Rows below include a role only when a source record, a generated proposal, or a simulated act names it. A missing role is not treated as inactivity.",
    "The progress cutoff is " + facts.clock.progressReportAsOf + ". Later acts are listed separately and were not known at that cutoff.",
    "",
    "## Duties",
    "",
    (facts.responsibilities || []).map((row) => "- " + row.duty + ": " + row.status.replace(/_/g, " ") + ". Technical Support acceptance does not confirm Engineering investigation, remediation, or delivery.").join("\n"),
    "Engineering is not assigned automatically.",
    "",
    ...ordered.map((role) => {
      const proposal = facts.owners.find((owner) => owner.role === role)
      const evidence = proposal ? proposal.evidenceIds.join(", ") : "none on a source proposal"
      const owned = facts.actions.filter((action) => accepted(finalActs, action.actionId) && accepted(finalActs, action.actionId)?.actorRole === role)
      const caseHits = nullCases.filter((row) => accepted(finalActs, row.caseId)?.actorRole === role)
      return [
        "### " + roleLabel(role),
        "",
        "- Stakeholder role: " + roleLabel(role) + " (" + role + ").",
        "- Proposed responsibilities: " + (proposal ? duty(role) : "No standing proposal. This role appears only on a simulated act."),
        "- Supporting evidence: " + evidence + ".",
        "- Confirmation status at the progress cutoff: " + confirmation(role, facts, progressActs),
        "- Accepted ownership in the simulation by the final cutoff: " + (
          owned.length + caseHits.length === 0
            ? "none recorded for this role."
            : owned.map((action) => actionTitle(action, facts)).concat(caseHits.map((row) => row.caseId + " (" + envText(row.impact) + ")")).join("; ") + "."
        ),
      ].join("\n")
    }),
    "",
    "## Outstanding responsibilities at the progress cutoff",
    "",
    outstanding.length === 0 ? "No generated action was still unaccepted at the progress cutoff." : outstanding.map((action) => "- " + actionTitle(action, facts) + " (id " + action.actionId + ") is not confirmed.").join("\n"),
    nullCases.length === 0 ? "No visible case has a null owner." : nullCases.map((row) => "- " + row.caseId + " source owner is null. Simulated acceptance at the progress cutoff: " + (accepted(progressActs, row.caseId) ? "recorded" : "not recorded") + ".").join("\n"),
    later.length === 0 ? "" : "Accepted after the progress cutoff, and only inside the simulation: " + later.map((action) => actionTitle(action, facts)).join("; ") + ".",
  ]
}

function dependencyText(action: ActionProposal, facts: ReportFacts): string {
  const issue = facts.issues.find((row) => row.issueId === action.sourceId)
  const caseRow = facts.cases.find((row) => row.caseId === action.sourceId)
  const related = issue ? issue.relatedIds : caseRow ? caseRow.relatedIds : []
  const linkedIssues = facts.issues.filter((row) => row.relatedIds.indexOf(action.sourceId) !== -1).map((row) => row.issueId)
  const ids = related.concat(linkedIssues)
  if (ids.length === 0) return "No dependency is recorded."
  return "Linked records: " + ids.join(", ") + "."
}

function followUp(action: ActionProposal, facts: ReportFacts, cutoff: string): string {
  const issue = facts.issues.find((row) => row.issueId === action.sourceId || row.relatedIds.indexOf(action.sourceId) !== -1)
  const updates = byCutoff(facts.statuses, cutoff).filter((row) => row.targetId === action.sourceId || (issue && row.targetId === issue.issueId))
  const latest = updates.slice().sort((a, b) => time(a.evidenceAvailableAt) - time(b.evidenceAvailableAt))[updates.length - 1]
  const delivery = issue ? envText(issue.deliveryDate) : "unknown"
  const commitment = issue ? envText(issue.deliveryCommitment) : "unknown"
  const status = latest ? " Latest status at " + latest.evidenceAvailableAt + ": " + envText(latest.statement) : " No status update for this item is in evidence at this cutoff."
  return "Delivery date: " + delivery + ". Commitment: " + commitment + ". A delivery date is not a resolution." + status
}

export function actionLines(action: ActionProposal, facts: ReportFacts, cutoff: string): string[] {
  const issue = facts.issues.find((row) => row.issueId === action.sourceId)
  const caseRow = facts.cases.find((row) => row.caseId === action.sourceId)
  const hit = accepted(actsUntil(facts.applied, cutoff), action.actionId)
  const contact = issue && issue.contactRole.state === "value" ? roleLabel(issue.contactRole.value) : "none recorded"
  const description = caseRow ? envText(caseRow.noteText) : issue ? envText(issue.summary) : "No description is on the source record."
  return [
    "- " + actionTitle(action, facts),
    "  id " + action.actionId,
    "  rule " + action.ruleId,
    "  source " + action.sourceType + " " + action.sourceId,
    "  track " + action.track,
    "  severity " + action.severity,
    "  complexity " + action.complexity,
    "  issue " + description,
    "  proposed owner Technical Support. Engineering contact: " + contact + ".",
    "  ownership " + (hit ? "accepted in the simulation at " + hit.at + " by " + roleLabel(hit.actorRole) + ". The source owner was not rewritten." : "not confirmed."),
    "  next step " + action.acceptanceCriteria,
    "  dependency " + dependencyText(action, facts),
    "  follow-up " + followUp(action, facts, cutoff),
    "  current status " + (caseRow ? envText(caseRow.status) : "no case status") + ". Resolution evidence: " + (issue ? envText(issue.resolutionEvidence) : "none on a case") + ".",
    "  acceptance " + action.acceptanceCriteria,
    "  evidence " + action.evidenceIds.join(", "),
  ]
}

export function progressBody(facts: ReportFacts): string[] {
  const cutoff = facts.clock.progressReportAsOf
  const acts = actsUntil(facts.applied, cutoff)
  const updates = byCutoff(facts.statuses, cutoff)
  const cases = byCutoff(facts.cases, cutoff)
  const issues = byCutoff(facts.issues, cutoff)
  const groups = caseGroups(cases)
  const quick = facts.actions.filter((action) => facts.actionGroups ? facts.actionGroups.quick.indexOf(action.actionId) !== -1 : action.track === "A")
  const core = facts.actions.filter((action) => facts.actionGroups ? facts.actionGroups.core.indexOf(action.actionId) !== -1 : action.track === "B")
  const routine = facts.actions.filter((action) => facts.actionGroups ? facts.actionGroups.routine.indexOf(action.actionId) !== -1 : action.track === "ordinary_support")
  const operational = facts.conversation.messages.filter((row) => row.operationalUrgency === "operational")
  return [
    facts.banner,
    "",
    "Cutoff " + cutoff + ". This draft is not posted.",
    "Sender: unresolved (MG-4). Audience: unresolved (MG-4). Cadence: unresolved (MG-4).",
    "",
    "## Executive summary",
    "",
    (operational[0] ? envText(operational[0].text) : "No operational message is on the thread.") +
      " Visible cases: " + groups.escalation.length + " in escalation and " + groups.routine.length + " routine. Recommendation: " + facts.recommendation + ".",
    updates.length === 0
      ? "No status update was available at this cutoff."
      : "Status in evidence: " + updates.map((row) => envText(row.statement)).join(" "),
    "",
    "## Completed actions",
    "",
    "No generated action is complete. No source record cites a resolution.",
    acts.length === 0
      ? "No simulated act had occurred by this cutoff."
      : "Coordination recorded by this cutoff: " + acts.map((act) => roleLabel(act.actorRole) + " " + act.action + " at " + act.at).join("; ") + ".",
    "",
    "## Actions in progress",
    "",
    facts.actions.length === 0
      ? "No action was generated."
      : facts.actions.map((action) => actionTitle(action, facts) + " remains open.").join(" "),
    "",
    "## Outstanding quick wins",
    "",
    quick.length === 0 ? "No escalation quick-win action was generated." : quick.map((action) => actionTitle(action, facts)).join("; ") + ".",
    "",
    "## Core investigations",
    "",
    core.length === 0 ? "No core investigation was generated." : core.map((action) => actionTitle(action, facts)).join("; ") + ".",
    "",
    "## Routine support",
    "",
    "Routine support is separate from escalation quick wins, core investigations, and escalation progress counts.",
    routine.length === 0 ? "No routine-support action was generated." : routine.map((action) => actionTitle(action, facts)).join("; ") + ".",
    "",
    "## Engineering dependencies",
    "",
    issues.length === 0
      ? "Unknown. No engineering issue was visible at this cutoff."
      : issues.map(issueLine).join("\n"),
    "",
    "## Blockers",
    "",
    "Unknown. No source row is marked as a blocker, and the blocker threshold is unresolved (MG-6).",
    "",
    "## Changes since intake",
    "",
    "Intake message: " + (operational[0] ? envText(operational[0].text) : "none") + ".",
    acts.filter((act) => time(act.at) > time(facts.clock.activatedAt)).length === 0
      ? "No simulated act after activation was available at this cutoff."
      : "Since activation: " + acts.filter((act) => time(act.at) >= time(facts.clock.activatedAt)).map((act) => act.action + " at " + act.at).join("; ") + ".",
    updates.length === 0 ? "No status update had arrived since intake." : "New status: " + updates.map((row) => row.updateId + " at " + row.evidenceAvailableAt + " — " + envText(row.statement)).join(" "),
    "",
    "## Upcoming follow-ups",
    "",
    issues.some((row) => row.deliveryDate.state === "value")
      ? issues.filter((row) => row.deliveryDate.state === "value").map((row) => row.issueId + " delivery " + envText(row.deliveryDate) + " commitment " + envText(row.deliveryCommitment) + ". A delivery date is not a resolution.").join(" ")
      : "No confirmed follow-up date is in evidence at this cutoff.",
    "",
    "## Decisions requiring human attention",
    "",
    ...bullet([
      "Production decider: unresolved (O-001).",
      "Elevated coordination: " + (condition(facts, "Elevated coordination")?.result || "unknown") + ".",
      "Checklist recommendation: " + facts.recommendation + ".",
      validationSentence(validationState(facts, cutoff)),
    ]),
  ]
}

function actOutcome(act: Act): { decision: string; outcome: string } {
  const target = targetOf(act)
  if (act.action === "manual_activation") return { decision: "manual activation recorded", outcome: "playbook marked activated in the simulation" }
  if (act.action === "urgent_handoff_acceptance") return { decision: "urgent handoff accepted", outcome: "handoff recorded" }
  if (act.action === "identity_confirmation") return { decision: "identity candidate confirmed", outcome: "scoped reads became authorized" }
  if (act.action === "formal_escalation_approval") return { decision: "formal escalation approved inside the simulation", outcome: "source-evidence history was not modified" }
  if (act.action === "lead_acceptance" || act.action === "support_acceptance") return { decision: "role proposal accepted", outcome: "no source record was written" }
  if (act.action === "ownership_acceptance") return { decision: "fictional ownership accepted for " + target, outcome: "the source owner field was not rewritten" }
  if (act.action === "ownership_exception") return { decision: "fictional exception recorded for " + target, outcome: "this is not an exception policy (MG-1)" }
  if (act.action === "technical_disposition_review") return { decision: "technical disposition reviewed", outcome: "review recorded" }
  if (act.action === "satisfaction_review") return { decision: "satisfaction review recorded", outcome: "evidence standard remains unresolved (MG-2)" }
  if (act.action === "stakeholder_agreement") return { decision: "stakeholder agreement recorded", outcome: "production closure remains unresolved" }
  if (act.action === "closure") return { decision: "closure recorded as fiction", outcome: "this is not a completed production closure" }
  if (act.action === "standing_determination") return { decision: "standing determination recorded as fiction", outcome: "no score was calculated" }
  return { decision: act.action + " recorded", outcome: "no source record was written" }
}

export function ledgerBody(facts: ReportFacts): string[] {
  const cutoff = facts.clock.finalReportAsOf
  const rows = byCutoff(facts.contributions, cutoff).slice().sort((a, b) => time(a.eventAt) - time(b.eventAt) || a.contributionId.localeCompare(b.contributionId))
  const acts = actsUntil(facts.applied, cutoff)
  return [
    facts.banner,
    "",
    "Contributions list role, action, decision, and outcome. They do not order people or infer that an absent role failed to act.",
    "",
    "## Source contributions",
    "",
    rows.length === 0
      ? "No contribution rows were supplied."
      : rows.map((row) => "- " + row.actorRole + " role " + envText(row.role) + " action " + envText(row.action) + " decision " + envText(row.decision) + " outcome " + envText(row.outcome) + " source " + row.sourceId + " at " + row.eventAt).join("\n"),
    "",
    "## Simulated activity",
    "",
    acts.length === 0
      ? "No simulated act was applied by the final cutoff."
      : acts.map((act) => {
        const text = actOutcome(act)
        return "- " + act.at + " " + roleLabel(act.actorRole) + " action " + act.action + " decision " + text.decision + " outcome " + text.outcome + " evidence " + (act.evidenceIds.join(", ") || "none")
      }).join("\n"),
  ]
}

export function readinessBody(facts: ReportFacts): string[] {
  const cutoff = facts.clock.closureAssessmentAsOf
  const acts = actsUntil(facts.applied, cutoff)
  const reviews = acts.filter((act) => ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].indexOf(act.action) !== -1)
  const updates = byCutoff(facts.statuses, cutoff)
  const openActions = facts.actions.filter((action) => !accepted(acts, action.actionId))
  const nullCases = facts.cases.filter((row) => row.owner.state === "null" && !accepted(acts, row.caseId))
  const unresolved = facts.issues.filter((row) => row.resolutionEvidence !== "cited")
  const validation = validationState(facts, cutoff)
  return [
    facts.banner,
    "",
    "Cutoff " + cutoff + ". Later closure reviews are not included.",
    "Production closure authority: unresolved (O-001).",
    "Ready: no. Reviews visible at this cutoff: " + (reviews.map((act) => act.action).join(", ") || "none") + ".",
    "This file is not the final closure report.",
    "",
    "## Addressed",
    "",
    acts.length === 0 ? "No simulated act was visible at this cutoff." : acts.map((act) => roleLabel(act.actorRole) + " " + act.action + " at " + act.at).join("; ") + ".",
    "",
    "## Still open",
    "",
    unresolved.length === 0 ? "No engineering issue is in evidence." : unresolved.map((row) => row.issueId + " resolution " + envText(row.resolutionEvidence) + ". " + envText(row.summary)).join(" "),
    "Open cases remain " + facts.cases.filter((row) => row.status === "open").map((row) => row.caseId).join(", ") + ".",
    "",
    "## Workaround",
    "",
    validation.state === "not_validated"
      ? "Not validated. " + validationSentence(validation)
      : validation.state === "validated"
        ? validationSentence(validation) + " That does not cite a resolution."
        : validationSentence(validation),
    "",
    "## Engineering dependencies",
    "",
    facts.issues.length === 0 ? "Unknown. No engineering issue was read." : facts.issues.map(issueLine).join("\n"),
    updates.length === 0 ? "No engineering status was available at this cutoff." : "Status available: " + updates.map((row) => envText(row.statement)).join(" "),
    "",
    "## Customer satisfaction",
    "",
    reviews.some((act) => act.action === "satisfaction_review")
      ? "A satisfaction review act is visible at this cutoff. The evidence standard is still unresolved (MG-2)."
      : "Unknown. No satisfaction review is at or before this cutoff (MG-2).",
    "",
    "## Outstanding ownership",
    "",
    openActions.length === 0 ? "Every generated action has a simulated acceptance visible at this cutoff." : openActions.map((action) => actionTitle(action, facts)).join("; ") + " — ownership not confirmed at this cutoff.",
    nullCases.length === 0 ? "No null-owner case is still without a simulated acceptance." : "Null owner still open: " + nullCases.map((row) => row.caseId).join(", ") + ".",
    "",
    "## Missing closure prerequisites",
    "",
    ...bullet([
      reviews.length < 3 ? "Technical disposition, satisfaction, and stakeholder agreement are not all visible at this cutoff." : "All three review types are visible at this cutoff.",
      openActions.length > 0 ? "Generated actions still lack a simulated acceptance." : "Generated actions have simulated acceptances.",
      nullCases.length > 0 ? "At least one null-owner case has no simulated acceptance." : "No null-owner case is waiting.",
    ]),
    "",
    "## Why closure is not recommended",
    "",
    "Closure is not recommended at this cutoff. " +
      (reviews.length < 3 ? "The three review acts are not all visible. " : "") +
      (openActions.length > 0 ? "Generated-action ownership is not all visible. " : "") +
      (nullCases.length > 0 ? "A null-owner case has no simulated acceptance. " : "") +
      "No source record cites a resolution.",
    "",
    "## Concerns at this cutoff",
    "",
    "These dispositions use only evidence available at the readiness cutoff. Later closure evidence is not included.",
    (facts.readinessConcerns || []).length === 0
      ? "No relevant concern was visible at this cutoff."
      : (facts.readinessConcerns || []).map((row) => "- " + row.id + " " + row.disposition + " (" + row.reason + ")").join("\n"),
  ]
}

function timeline(facts: ReportFacts, cutoff: string): string[] {
  const events: { at: string; text: string }[] = []
  for (const message of facts.conversation.messages) {
    if (time(message.evidenceAvailableAt) <= time(cutoff)) events.push({ at: message.eventAt, text: "Message " + message.messageId + " from " + roleLabel(message.speakerRole) })
  }
  for (const act of actsUntil(facts.applied, cutoff)) {
    if (act.action === "standing_determination") continue
    events.push({ at: act.at, text: roleLabel(act.actorRole) + " " + act.action.replace(/_/g, " ") })
  }
  for (const row of byCutoff(facts.statuses, cutoff)) {
    events.push({ at: row.eventAt, text: "Status " + row.updateId + " by " + roleLabel(row.authorRole) + ": " + envText(row.statement) })
  }
  events.sort((a, b) => time(a.at) - time(b.at) || a.text.localeCompare(b.text))
  return events.map((event) => "- " + event.at + " — " + event.text)
}

export function closureBody(facts: ReportFacts): string[] {
  const cutoff = facts.clock.finalReportAsOf
  const acts = actsUntil(facts.applied, cutoff)
  const reviews = acts.filter((act) => ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].indexOf(act.action) !== -1)
  const updates = byCutoff(facts.statuses, cutoff)
  const validation = validationState(facts, cutoff)
  const owned = defectOwnership(facts, cutoff)
  const intake = facts.clock.initialAssessmentAsOf
  const groups = caseGroups(byCutoff(facts.cases, cutoff))
  const supportActs = acts.filter((act) => act.actorRole === "technical_support")
  const engineering = facts.contributions.filter((row) => row.actorRole === "engineering_contact" && time(row.evidenceAvailableAt) <= time(cutoff))
  const header = facts.closed
    ? "Cutoff " + cutoff + ". Production closure: unresolved. Simulated closure: recorded as fiction. This is not a completed production closure. Archive reference: unresolved (SR-014, O-004)."
    : "DRAFT. Closure is not complete. This file does not record closure. This is not a completed production closure. Cutoff " + cutoff + ". Archive reference: unresolved (SR-014, O-004)."
  const began = facts.conversation.messages.find((row) => row.operationalUrgency === "operational")
  return [
    facts.banner,
    "",
    header,
    "",
    "## 1. Executive summary",
    "",
    "Production closure: unresolved. Simulated closure: " + (facts.closed ? "recorded as fiction" : "not recorded") + ". Closure decision: " + (facts.closureDecision ? facts.closureDecision.decision : "not attempted") + ". A blocked decision is not a successful lifecycle transition.",
    began ? "The escalation began with " + began.messageId + ": " + envText(began.text) : "No operational message explains the start.",
    "Sentinel found " + groups.escalation.length + " in-escalation cases and " + groups.routine.length + " routine cases. Recommendation: " + facts.recommendation + ".",
    facts.closed
      ? "Fictional stakeholders recorded closure only after the review acts below. The source still does not cite a resolution."
      : "Closure is not complete. No closure act is applied in this run.",
    "",
    "## 2. Agency and impact",
    "",
    "Account " + (facts.accountId || "unconfirmed") + ". " + (facts.identity ? "Label: " + facts.identity.candidates.map((item) => item.label).join(", ") + "." : "Identity was not confirmed."),
    "Escalation impact: " + (groups.escalation.map((row) => row.caseId + " " + envText(row.impact)).join("; ") || "none"),
    "Routine impact, kept separate: " + (groups.routine.map((row) => row.caseId + " " + envText(row.impact)).join("; ") || "none"),
    "",
    "## 3. Initial and final conditions",
    "",
    "At intake (" + intake + "): " + (began ? envText(began.text) : "no operational message") + " Cases already in evidence described the impacts in section 2. Delivery dates in evidence were " + (facts.issues.map((row) => row.issueId + " " + envText(row.deliveryDate)).join("; ") || "unknown") + ".",
    "At the final cutoff (" + cutoff + "): " + (updates.length === 0 ? "no status update had arrived." : updates.map((row) => envText(row.statement)).join(" ")),
    "What changed: coordination acts were recorded, and status updates arrived. " + validationSentence(validation) + " What did not change: no resolution is cited, and a null delivery date was not replaced with a commitment.",
    "",
    "## 4. Stakeholders",
    "",
    ...bullet(facts.owners.map((owner) => roleLabel(owner.role) + " — " + duty(owner.role) + " Confirmation by the final cutoff: " + confirmation(owner.role, facts, acts))),
    "",
    "## 5. Technical findings",
    "",
    facts.issues.length === 0 ? "No engineering issue was read." : facts.issues.map(issueLine).join("\n"),
    "A confirmed delivery date is not a confirmed resolution. No source record cites a resolution, so nothing is reported as resolved. " + validationSentence(validation) + (owned.accepted ? " Accepted ownership of the open defect: " + owned.evidence.join(", ") + "." : " Accepted ownership of every open defect: not recorded at this cutoff."),
    "",
    "## 6. Salesforce dispositions",
    "",
    "The playbook wrote no source record. Null owners stay null.",
    groups.escalation.map(caseLine).join("\n"),
    "Routine cases stayed on ordinary support: " + (groups.routine.map((row) => row.caseId + " " + envText(row.impact)).join("; ") || "none") + ".",
    "",
    "## 7. Jira and dependencies",
    "",
    ...bullet(updates.map((row) => row.updateId + " " + envText(row.statement))),
    updates.length === 0 ? "No status update was available by the final cutoff." : "",
    "",
    "## 8. Timeline",
    "",
    ...timeline(facts, cutoff),
    "",
    "## 9. Contributions",
    "",
    "Technical Support, from the records and simulated acts: " + (supportActs.length === 0 ? "no Technical Support act was applied by this cutoff." : supportActs.map((act) => act.action + " at " + act.at).join("; ") + ".") + " That work did not rewrite a case and did not cite a fix.",
    "Engineering or other stakeholders: " + (engineering.length === 0 ? "no engineering contribution row was available by this cutoff." : engineering.map((row) => envText(row.action) + " — " + envText(row.outcome)).join("; ") + "."),
    "No rank and no inference that an absent role failed to act. See ledger.",
    "",
    "## 10. Remaining commitments",
    "",
    facts.actions.length === 0
      ? "No generated commitment remains."
      : facts.actions.map((action) => {
        const hit = accepted(acts, action.actionId)
        return "- " + actionTitle(action, facts) + " (id " + action.actionId + ", track " + action.track + "). " + (hit ? "Ownership accepted in the simulation." : "Ownership not confirmed.") + " " + action.acceptanceCriteria
      }).join("\n"),
    "",
    "## 11. Closure reviews",
    "",
    reviews.length === 0 ? "No reviews at or before the final cutoff." : reviews.map((act) => roleLabel(act.actorRole) + " " + act.action + " at " + act.at).join("; ") + ".",
    facts.closed
      ? "The fictional manager recorded closure after those reviews. Simulated closure does not validate a workaround, does not complete an open action, and does not make ordinary support sustainable. " + validationSentence(validation) + (validation.state === "validated" && owned.accepted ? " The open defect remains under accepted ownership. That is not a resolution." : " Operational restoration is not established by the closure act.")
      : "Closure is not complete, so these reviews do not accept closure.",
    "",
    "## 12. Standing",
    "",
    "Not included in this cutoff. A later determination, if any, is only in standing.md under standingAsOf.",
    "",
    "## 13. History",
    "",
    "See history.md. The source-evidence count is separate from the simulated count. Verified source records: " + (facts.history.filter((row) => row.kind === "formal" && row.coverageNote === "cited").map((row) => row.historyId).sort().join(", ") || "none") + ".",
    "",
    "## 14. Sources and conflicts",
    "",
    "Conflicts are kept. Unknown stays unknown.",
    facts.issues.filter((row) => typeof row.class !== "string").map((row) => row.issueId + " class is " + envText(row.class) + ".").join(" ") || "No unknown engineering class was in evidence.",
    facts.duplicates.length === 0 ? "No duplicate relationship was kept." : "Duplicates: " + facts.duplicates.map((row) => row.relationshipId + " " + row.leftId + " " + row.rightId).join("; ") + ".",
    "",
    "## 15. Reviewers and archive",
    "",
    "Archive reference: unresolved (SR-014).",
    reviews.length === 0 ? "No review role is recorded at this cutoff." : "Review roles, not named employees: " + reviews.map((act) => roleLabel(act.actorRole)).join(", ") + ".",
  ]
}

export function standingBody(facts: ReportFacts): string[] {
  const cutoff = facts.clock.standingAsOf || facts.clock.finalReportAsOf
  const routine = facts.cases.filter((row) => row.scope === "routine")
  const escalation = facts.cases.filter((row) => row.scope === "in_escalation")
  const defects = openDefects(facts)
  const validation = validationState(facts, cutoff)
  const owned = defectOwnership(facts, cutoff)
  const assessment = facts.operationalAssessment || "unknown"
  const decision = facts.closureDecision
  let ordinary: string
  if (assessment === "supported") {
    ordinary = "Operational assessment: supported in the simulation. Every relevant concern is resolved, mitigated, or transferred, and Technical Support coordination is confirmed. An open defect may remain. Resolution evidence remains none. This is not a resolution. Engineering acceptance was not inferred."
  } else if (assessment === "unknown") {
    ordinary = "Operational assessment: unknown. Conflicting or missing evidence keeps the result unknown. Individual concern dispositions are listed below."
  } else if (validation.state === "not_validated") {
    ordinary = "Operational assessment: not supported. Ordinary support is not sustainable from these records because operational restoration is not evidenced. " + validationSentence(validation) + " An open engineering defect is not, by itself, a finding that ordinary support is unsustainable."
  } else {
    ordinary = "Operational assessment: not supported. One validated workaround does not dispose every relevant concern. Ordinary support is not sustainable as a full restoration. Individual concern dispositions are listed below."
  }
  const concernLines = (facts.concerns || []).map((row) => row.id + " " + row.disposition + " (" + row.reason + ") evidence " + (row.evidenceIds.join(", ") || "none"))
  const dutyLines = (facts.responsibilities || []).map((row) => row.duty + ": " + row.status.replace(/_/g, " ") + ". Role " + roleLabel(row.role) + ".")
  const closureLine = decision
    ? "Closure decision: " + decision.decision + ". " + (decision.decision === "applied" ? "The fictional closure rule allowed the transition." : decision.decision === "blocked" ? "This is not a successful lifecycle transition." : "No closure act was attempted.")
    : "Closure decision: not attempted."
  return [
    facts.banner,
    "",
    facts.clock.standingAsOf
      ? "Cutoff " + cutoff + ". Simulated determination: " + (facts.standing ? "fictional simulation" : "not recorded") + "."
      : "standingAsOf is absent. No standing output is authorized.",
    "Production standing: unresolved (MG-8). Score: none.",
    "Closing an escalation does not set production standing.",
    "Simulated closure does not validate a workaround and does not complete an action.",
    "",
    "## Evidence",
    "",
    facts.standing
      ? "A fictional manager recorded standing_determination at or before the standing cutoff. The act carries no score."
      : "No standing act was applied.",
    validationSentence(validation),
    "Routine cases: " + (routine.map((row) => row.caseId + " " + envText(row.impact)).join("; ") || "none") + ".",
    "In-escalation cases still on the source: " + (escalation.map((row) => row.caseId + " " + envText(row.impact)).join("; ") || "none") + ".",
    defects.length === 0
      ? "No open documented or suspected defect was in the read issues."
      : "Open defect, not a resolution: " + defects.map((row) => row.issueId + " resolution " + envText(row.resolutionEvidence)).join("; ") + ".",
    owned.accepted
      ? "Technical Support accepted the defect-tracking action (" + owned.evidence.join(", ") + "). That acceptance is coordination. It is not Engineering acceptance."
      : "Technical Support acceptance of every open defect-tracking action: not recorded at this cutoff.",
    closureLine,
    decision && decision.blockers.length > 0 ? "Closure blockers: " + decision.blockers.join("; ") + "." : "Closure blockers: none.",
    "Satisfaction review recorded: " + (decision && decision.satisfactionReviewRecorded ? "yes" : "no") + ". Satisfaction outcome: " + (decision ? decision.satisfactionOutcome : "unknown") + ". A review act is not proof of customer satisfaction. This rule is fictional.",
    "",
    "## Concerns",
    "",
    concernLines.length === 0 ? "No relevant operational concern was in evidence." : concernLines.map((line) => "- " + line).join("\n"),
    "",
    "## Responsibilities",
    "",
    dutyLines.length === 0 ? "No responsibility row was recorded." : dutyLines.map((line) => "- " + line).join("\n"),
    "",
    "## Ordinary support",
    "",
    ordinary,
    assessment === "supported"
      ? "Positive good-standing in the simulation: supported by the evidence above. Production standing remains unresolved. A closure exception did not create this result."
      : "Positive good-standing in the simulation: not supported.",
  ]
}

const INDEX: { file: string; label: string; about: string }[] = [
  { file: "assessment.md", label: "Initial assessment", about: "What the records showed at intake, with routine cases kept separate." },
  { file: "qualification.md", label: "Qualification", about: "The checklist and the recommendation. The production decider stays unresolved." },
  { file: "urgent-handoff.md", label: "Urgent handoff", about: "The pre-identity handoff, limited to conversation messages." },
  { file: "ownership.md", label: "Stakeholder matrix", about: "Proposed roles, evidence, and which ownership acts had occurred." },
  { file: "actions.md", label: "Action plan", about: "Generated actions with descriptions, owners, and acceptance criteria." },
  { file: "progress.md", label: "Progress draft", about: "What had changed by the progress cutoff. This draft is not posted." },
  { file: "ledger.md", label: "Contribution ledger", about: "Source contributions and simulated acts. No ranking." },
  { file: "closure-readiness.md", label: "Closure readiness", about: "Why closure was or was not recommended at the readiness cutoff." },
  { file: "closure-report.md", label: "Final escalation report", about: "The fifteen-section report. A draft does not mean closure." },
  { file: "standing.md", label: "Standing", about: "The simulated determination. Production standing stays unresolved. Score: none." },
  { file: "history.md", label: "History", about: "Source-evidence and simulated minimums. Not an annual total." },
  { file: "cases.md", label: "Salesforce cases", about: "The case table used by the reports." },
  { file: "jira.md", label: "Engineering issues", about: "Issue class, delivery, and resolution evidence." },
  { file: "activation.md", label: "Activation", about: "Whether manual activation happened. It is not formal approval." },
  { file: "audit.md", label: "Audit", about: "One row per simulated act. Approver stays unset." },
  { file: "corrections.md", label: "Corrections", about: "Correction acts, with the original kept." },
  { file: "sources.md", label: "Sources", about: "What was read, what was excluded, and what stayed unknown." },
]

export function indexDocument(facts: ReportFacts, runId: string, stopping: string, unresolved: string[], present: string[]): string {
  const available = new Set(present)
  const ordered = INDEX.filter((item) => available.has(item.file))
  const extras = present.filter((name) => !INDEX.some((item) => item.file === name)).sort()
  return [
    "# Run index",
    "",
    facts.banner,
    "",
    "Run id: " + runId + ". This is not an escalation id (MG-14).",
    "Stopping point: " + stopping,
    "Unresolved decisions: " + unresolved.join(", "),
    "Measurement methods and organizational targets remain unresolved (MG-12).",
    "",
    "## Suggested reading order",
    "",
    ...ordered.map((item, index) => (index + 1) + ". [" + item.label + "](" + item.file + ") — " + item.about),
    ...extras.map((name) => "- [" + name + "](" + name + ")"),
    "",
  ].join("\n")
}

export interface SavedReportInput {
  reportType: string
  cutoff: string
  workspaceId: string
  agencyId: string
  body: string
  deskLines: string[]
  decisionLines: string[]
  concernLines: string[]
  limitation: string
  closed: boolean
  proposerId: string
  proposerVersion: string
  policyVersion?: string
  sourceRevision?: string
  snapshotId?: string
  engineWindow?: string
  evidenceIds?: string[]
  generatedAt?: string
}

export function concernsReport(rows: Array<{ id: string; disposition: string; reason: string }>, cutoff: string): string {
  const groups = ["resolved", "mitigated", "transferred", "outstanding", "unknown"]
  const lines = ["Concerns at " + cutoff + ". A disposition is computed from fictional evidence, not from an operator task status.", ""]
  for (const name of groups) {
    const found = rows.filter((row) => row.disposition === name)
    lines.push(name + ": " + (found.length === 0 ? "none" : found.map((row) => row.id + " (" + row.reason + ")").join("; ")) + ".")
  }
  return lines.join("\n")
}

export function agencyHistoryReport(input: {
  agencyId: string
  verifiedFormal: string[]
  unknownCoverage: number
  simulatedFormal: string[]
  reopened: string[]
  preliminary: string[]
  demonstrations: string[]
  routineNote: string
}): string {
  return [
    "Agency escalation history for " + input.agencyId + ".",
    "This is not an annual production total and it does not resolve MG-4.",
    "Verified formal source records: " + (input.verifiedFormal.join(", ") || "none") + ". Count: " + String(input.verifiedFormal.length) + ".",
    "Source records whose coverage is not cited: " + String(input.unknownCoverage) + ".",
    "Actual total: unknown. The verified count is a minimum, not a complete year.",
    "Simulated formal approvals in coordination workspaces, listed separately and not added to the source total: " + (input.simulatedFormal.join(", ") || "none") + ".",
    "Reopened source records: " + (input.reopened.join(", ") || "none") + ".",
    "Preliminary coordination workspaces, not formal escalations: " + (input.preliminary.join(", ") || "none") + ".",
    "Read-only demonstration scenarios, not counted: " + (input.demonstrations.join(", ") || "none") + ".",
    input.routineNote,
    "Repeated demonstration runs do not increase the verified formal count.",
    "Escalation frequency does not block urgent support coordination.",
  ].join("\n")
}

export function composeSavedReport(input: SavedReportInput): { content: string; status: "draft" | "simulated" } {
  const status = input.reportType === "final" && input.closed ? "simulated" : "draft"
  const closureLine = input.closed
    ? "Fictional closure decision: applied in the simulation. Production closure remains unresolved. This is not a successful production close."
    : "Fictional closure decision: not applied. This report is a draft and does not record a completed escalation."
  const content = [
    "Report availability is not operational completion.",
    "Workspace " + input.workspaceId + ". Agency " + input.agencyId + ".",
    "Report type: " + input.reportType + ". Requested cutoff: " + input.cutoff + ".",
    "Selected cutoff: " + input.cutoff + ". Engine window: " + (input.engineWindow || "not named") + ".",
    "Source snapshot: " + (input.snapshotId || "none") + ".",
    "Evidence available at the selected cutoff: " + ((input.evidenceIds || []).join(", ") || "none") + ".",
    "Policy " + (input.policyVersion || "none") + ". Proposer " + (input.proposerId || "none") + " " + (input.proposerVersion || "none") + ".",
    "Workspace revision and generation time stay on the saved report. A later report does not rewrite them into this narrative.",
    input.limitation,
    closureLine,
    "Standing is a separate determination and is not inserted into an earlier cutoff.",
    "Operator notes and task status are not authoritative source evidence.",
    "",
    input.body,
    "",
    "## Concerns",
    input.concernLines.join("\n") || "No concern row was available.",
    "",
    "## Operator records at this cutoff",
    input.deskLines.join("\n") || "No operator record was available at this cutoff.",
    "",
    "## Decisions at this cutoff",
    input.decisionLines.join("\n") || "No decision was recorded at this cutoff.",
    "",
  ].join("\n")
  return { content, status }
}
