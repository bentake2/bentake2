import { proposalId } from "./ids"
import type {
  ActionProposal,
  CaseRow,
  ConditionResult,
  Envelope,
  JiraRow,
  OwnerProposal,
  TagRow,
} from "./model"
import { time } from "./validate"

export interface Visible {
  cases: CaseRow[]
  issues: JiraRow[]
  tags: TagRow[]
  caseRetrieval: string
  jiraRetrieval: string
  jiraRead: boolean
}

function available<T extends { evidenceAvailableAt: string }>(rows: T[], asOf: string): T[] {
  return rows.filter((row) => time(row.evidenceAvailableAt) <= time(asOf))
}

function textOf(value: string | Envelope): string {
  if (typeof value === "string") return value
  if (value.state === "value") return value.value
  if (value.state === "null") return "null"
  if (value.state === "unknown") return "unknown"
  return "unresolved"
}

function tagsFor(tags: TagRow[], name: string): TagRow[] {
  return tags.filter((tag) => tag.tag === name)
}

function condition(
  name: string,
  result: ConditionResult["result"],
  evidenceIds: string[],
  reason: string,
): ConditionResult {
  return { name, result, evidenceIds: evidenceIds.slice().sort(), reason }
}

export function evaluateConditions(visible: Visible, asOf: string): ConditionResult[] {
  const cases = available(visible.cases, asOf).slice().sort((a, b) => a.caseId.localeCompare(b.caseId))
  const issues = available(visible.issues, asOf).slice().sort((a, b) => a.issueId.localeCompare(b.issueId))
  const tags = available(visible.tags, asOf)
  const out: ConditionResult[] = []
  for (const name of [
    ["Recurring theme", "recurring_theme", "recurring_theme_denied"],
    ["Dissatisfaction", "dissatisfaction", "dissatisfaction_denied"],
    ["Renewal window", "renewal_window", "renewal_window_denied"],
    ["Elevated coordination", "elevated_coordination", "elevated_coordination_denied"],
  ] as const) {
    const positive = tagsFor(tags, name[1])
    const negative = tagsFor(tags, name[2])
    if (positive.length > 0 && negative.length > 0) {
      out.push(condition(name[0], "unknown", positive.concat(negative).map((tag) => tag.tagId), "conflicting evidence"))
    } else if (positive.length > 0) {
      out.push(condition(name[0], "met", positive.map((tag) => tag.tagId), "explicit tag"))
    } else if (negative.length > 0) {
      out.push(condition(name[0], "not_met", negative.map((tag) => tag.tagId), "explicit negative evidence"))
    } else {
      out.push(condition(name[0], "unknown", [], "absent tag is unknown"))
    }
  }

  const emptyDocs = cases.filter((row) => row.troubleshooting === "empty")
  const unknownDocs = cases.filter((row) => row.troubleshooting !== "present" && row.troubleshooting !== "empty")
  const inScope = cases.filter((row) => row.scope === "in_escalation")
  if (emptyDocs.length > 0) {
    out.push(condition("Incomplete documentation", "met", emptyDocs.map((row) => row.caseId), "empty troubleshooting"))
  } else if (
    visible.caseRetrieval === "complete" &&
    unknownDocs.length === 0 &&
    inScope.every((row) => row.troubleshooting === "present") &&
    cases.length > 0
  ) {
    out.push(condition("Incomplete documentation", "not_met", inScope.map((row) => row.caseId), "complete source and present notes"))
  } else {
    out.push(condition("Incomplete documentation", "unknown", [], "documentation is not established"))
  }

  const openIssues = issues.filter((row) => {
    const defect = row.class === "documented_bug" || row.class === "suspected_bug"
    const tagged = tags.some((tag) => tag.targetId === row.issueId && tag.tag === "open_engineering")
    const resolved = row.resolutionEvidence === "cited"
    return (defect || tagged) && !resolved
  })
  const closedEnough = issues.length > 0 && issues.every((row) => {
    return row.class === "enhancement" || row.class === "explicitly_not_a_defect" || row.resolutionEvidence === "cited"
  })
  if (openIssues.length > 0) {
    out.push(condition("Open engineering item", "met", openIssues.map((row) => row.issueId), "open defect evidence"))
  } else if (visible.jiraRead && visible.jiraRetrieval === "complete" && closedEnough) {
    out.push(condition("Open engineering item", "not_met", issues.map((row) => row.issueId), "complete source without an open defect"))
  } else {
    out.push(condition("Open engineering item", "unknown", [], "engineering evidence is not established"))
  }

  const escalated = cases.filter((row) => row.scope === "in_escalation")
  const unknownScope = cases.filter((row) => row.scope !== "routine" && row.scope !== "in_escalation")
  if (escalated.length > 0) {
    out.push(condition("Only routine items", "not_met", escalated.map((row) => row.caseId), "an in-escalation case is present"))
  } else if (visible.caseRetrieval === "complete" && cases.length > 0 && unknownScope.length === 0) {
    out.push(condition("Only routine items", "met", cases.map((row) => row.caseId), "complete source of routine cases"))
  } else {
    out.push(condition("Only routine items", "unknown", [], "routine coverage is not established"))
  }
  return out
}

export function recommendationLine(conditions: ConditionResult[]): string {
  const byName = (name: string) => {
    const found = conditions.find((item) => item.name === name)
    if (!found) return "unknown" as const
    return found.result
  }
  const formal = [
    "Recurring theme",
    "Dissatisfaction",
    "Renewal window",
    "Incomplete documentation",
    "Open engineering item",
  ]
  const formalResults = formal.map(byName)
  if (formalResults.every((item) => item === "met")) return "formal escalation"
  const routine = byName("Only routine items")
  const elevated = byName("Elevated coordination")
  if (routine === "met" && formalResults.every((item) => item === "not_met")) return "standard support"
  if (elevated === "met" && formalResults.every((item) => item === "not_met")) return "elevated coordination"
  return "No recommendation — human determination required."
}

function hasTag(tags: TagRow[], targetId: string, name: string): boolean {
  return tags.some((tag) => tag.targetId === targetId && tag.tag === name)
}

export function generateActions(visible: Visible, asOf: string): ActionProposal[] {
  const cases = available(visible.cases, asOf).slice().sort((a, b) => a.caseId.localeCompare(b.caseId))
  const issues = available(visible.issues, asOf).slice().sort((a, b) => a.issueId.localeCompare(b.issueId))
  const tags = available(visible.tags, asOf)
  const actions: ActionProposal[] = []
  const push = (
    ruleId: string,
    sourceType: string,
    sourceId: string,
    track: string,
    severity: string,
    complexity: string,
    criteria: string,
    evidenceIds: string[],
  ) => {
    actions.push({
      actionId: proposalId("action", ruleId, sourceId, track),
      ruleId,
      sourceType,
      sourceId,
      track,
      severity,
      complexity,
      acceptanceCriteria: criteria,
      evidenceIds: evidenceIds.slice().sort(),
    })
  }
  for (const row of cases) {
    const severity = textOf(row.severity)
    if (row.troubleshooting === "empty" || hasTag(tags, row.caseId, "documentation_gap")) {
      push("RULE-A-DOC", "case", row.caseId, "A", severity, "quick", "The gap is filled or left explicitly unknown.", [row.caseId])
    }
    if (hasTag(tags, row.caseId, "workaround")) {
      push("RULE-A-WORKAROUND", "case", row.caseId, "A", severity, "quick", "The workaround is applied or documented as not applicable.", [row.caseId])
    }
    if (row.scope === "routine") {
      push("RULE-ORDINARY", "case", row.caseId, "ordinary_support", severity, "quick", "The item stays on ordinary support.", [row.caseId])
    }
    if (hasTag(tags, row.caseId, "unresolved_defect")) {
      push("RULE-B-DEFECT", "case", row.caseId, "B", severity, "core", "Engineering states whether a fix is committed. A delivery date is not a resolution.", [row.caseId])
    }
    if (hasTag(tags, row.caseId, "cross_team_dependency")) {
      push("RULE-B-DEPENDENCY", "case", row.caseId, "B", severity, "core", "The dependency has a team, a request, and a next follow-up.", [row.caseId])
    }
  }
  for (const row of issues) {
    const severity = textOf(row.severity)
    if (hasTag(tags, row.issueId, "workaround") || row.workaroundText.state === "value") {
      push("RULE-A-WORKAROUND", "jira", row.issueId, "A", severity, "quick", "The workaround is applied or documented as not applicable.", [row.issueId])
    }
    if (row.class === "documented_bug" || row.class === "suspected_bug" || hasTag(tags, row.issueId, "unresolved_defect")) {
      push("RULE-B-DEFECT", "jira", row.issueId, "B", severity, "core", "Engineering states whether a fix is committed. A delivery date is not a resolution.", [row.issueId])
    }
    if (hasTag(tags, row.issueId, "cross_team_dependency")) {
      push("RULE-B-DEPENDENCY", "jira", row.issueId, "B", severity, "core", "The dependency has a team, a request, and a next follow-up.", [row.issueId])
    }
  }
  return actions.sort((a, b) => a.actionId.localeCompare(b.actionId))
}

export function generateOwners(messages: { speakerRole: string; messageId: string }[], issues: JiraRow[]): OwnerProposal[] {
  const evidence = new Map<string, string[]>()
  const add = (role: string, id: string) => {
    const list = evidence.get(role) ?? []
    list.push(id)
    evidence.set(role, list)
  }
  add("technical_support", "rule:technical-support-always")
  for (const message of messages) {
    if (["account_executive", "csm", "pm", "initiating_stakeholder", "engineering_contact"].indexOf(message.speakerRole) !== -1) {
      add(message.speakerRole, message.messageId)
    }
  }
  for (const issue of issues) {
    if (issue.contactRole.state === "value") add(issue.contactRole.value, issue.issueId)
  }
  return Array.from(evidence.keys()).sort().map((role) => ({
    proposalId: proposalId("owner", role, "ownership", "none"),
    role,
    evidenceIds: (evidence.get(role) ?? []).sort(),
  }))
}

export function valueText(value: Envelope): string {
  if (value.state === "value") return value.value
  return value.state
}
