import { createHash } from "crypto"
import * as fs from "fs"
import * as path from "path"
import { evaluateConditions, generateActions, generateOwners, recommendationLine, valueText } from "./classify"
import { assertNodeVersion, installOfflineGuard } from "./guard"
import { canonicalize, proposalId } from "./ids"
import {
  FixtureError,
  UNRESOLVED_DECISIONS,
  type Act,
  type ActionProposal,
  type CaseFile,
  type CaseRow,
  type Clock,
  type ContributionRow,
  type Conversation,
  type DuplicateRow,
  type HistoryRow,
  type IdentityFile,
  type JiraFile,
  type JiraRow,
  type StatusRow,
  type TagRow,
  type WindowRow,
} from "./model"
import { actionBlock, bullet, conditionBlock, envText, lines } from "./render"
import { tripwire } from "./text"
import {
  assertOnly,
  assertString,
  assertTimestamp,
  envelope,
  enumValue,
  isObject,
  role,
  stringList,
  time,
  unique,
} from "./validate"

export interface RunOptions {
  fixtureDir: string
  outRoot: string
  runId?: string
}

export interface RunResult {
  ok: boolean
  errors: string[]
  opened: string[]
  outDir: string
  runId: string
  stoppingPoint: string
  unresolved: string[]
  files: string[]
}

const ALLOWED: Record<string, string[]> = {
  manual_activation: ["initiating_stakeholder", "account_executive"],
  urgent_handoff_acceptance: ["technical_support"],
  identity_confirmation: ["initiating_stakeholder", "account_executive", "fictional_manager"],
  formal_escalation_approval: ["fictional_manager"],
  lead_acceptance: ["account_executive", "csm", "pm", "initiating_stakeholder"],
  support_acceptance: ["technical_support"],
  ownership_acceptance: ["technical_support", "csm", "account_executive", "pm", "initiating_stakeholder"],
  ownership_exception: ["fictional_manager"],
  date_confirmation: ["technical_support", "engineering_contact", "fictional_manager"],
  technical_disposition_review: ["technical_support"],
  satisfaction_review: ["csm", "account_executive"],
  stakeholder_agreement: ["csm", "account_executive", "technical_support", "fictional_manager"],
  closure: ["fictional_manager"],
  standing_determination: ["fictional_manager"],
  recurrence_disposition: ["fictional_manager"],
  correction: ["account_executive", "csm", "technical_support", "engineering_contact", "fictional_manager", "initiating_stakeholder", "pm"],
}

export function run(options: RunOptions): RunResult {
  const opened: string[] = []
  try {
    assertNodeVersion()
    installOfflineGuard()
    const result = execute(options, opened)
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : "run failed"
    return {
      ok: false,
      errors: [message],
      opened,
      outDir: "",
      runId: options.runId ?? "",
      stoppingPoint: "rejected",
      unresolved: UNRESOLVED_DECISIONS.slice(),
      files: [],
    }
  }
}

function execute(options: RunOptions, opened: string[]): RunResult {
  const fixtureRoot = fixtureRootOf(options.fixtureDir)
  const outputRoot = outputRootOf(options.outRoot, fixtureRoot)
  const parts: string[] = []
  const manifest = readRequired(resolveInside(fixtureRoot, "manifest.json"), opened, parts) as Record<string, unknown>
  assertOnly(manifest, ["manifestVersion", "fixtureId", "fictional", "description", "files"], "manifest")
  if (manifest.manifestVersion !== "0.1") throw new FixtureError("manifest version is invalid")
  if (manifest.fictional !== true) throw new FixtureError("fixture is not fictional")
  const files = manifest.files
  if (!isObject(files)) throw new FixtureError("manifest files missing")
  const names = [
    "conversation", "identityCandidates", "cases", "jira", "tags", "duplicateRelationships",
    "statusUpdates", "contributions", "sourceHistory", "simulationActs", "clock", "illustrationWindows",
  ]
  assertOnly(files, names, "manifest files")
  for (const name of names) assertString(files[name], name)

  const conversation = parseConversation(readRequired(resolveInside(fixtureRoot, assertString(files.conversation, "conversation")), opened, parts))
  const clock = parseClock(readRequired(resolveInside(fixtureRoot, assertString(files.clock, "clock")), opened, parts))
  const windows = parseWindows(readRequired(resolveInside(fixtureRoot, assertString(files.illustrationWindows, "windows")), opened, parts))
  const acts = parseActs(readRequired(resolveInside(fixtureRoot, assertString(files.simulationActs, "acts")), opened, parts))
  const runIdentity = () => options.runId && options.runId.length > 0
    ? assertSafeRunId(options.runId)
    : createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16)

  const known = new Set<string>([conversation.conversationId, ...conversation.messages.map((m) => m.messageId)])
  const evidenceAt = new Map<string, string>()
  for (const message of conversation.messages) evidenceAt.set(message.messageId, message.evidenceAvailableAt)
  let stopping = "preliminary_coordination"
  let activated = false
  const applied: Act[] = []
  const superseded = new Set<string>()
  const semantic = new Set<string>()

  const activation = acts.find((act) => act.action === "manual_activation") ?? null
  if (activation) {
    checkAct(activation, known, clock, applied, superseded, semantic, evidenceAt)
    if (activation.at !== clock.activatedAt) throw new FixtureError("activation time does not match the clock")
    if (!activation.evidenceIds.some((id) => conversation.messages.some((m) => m.messageId === id))) {
      throw new FixtureError("activation is missing message evidence")
    }
    activated = true
    applied.push(activation)
    stopping = "playbook_activated"
  }

  const handoffId = proposalId("handoff", "urgent", conversation.conversationId, "none")
  const urgentMessages = conversation.messages.filter((message) => {
    return message.operationalUrgency === "operational" && time(message.evidenceAvailableAt) <= time(clock.activatedAt)
  })
  const handoffWritten = activated && urgentMessages.length > 0
  if (handoffWritten) {
    known.add(handoffId)
    evidenceAt.set(handoffId, clock.activatedAt)
  }

  if (!activated) {
    return finish(options, outputRoot, runIdentity(), opened, stopping, conversation, clock, windows, [], [], [], [], [], [], [], [], acts, applied, handoffWritten, urgentMessages, handoffId, null, false, [])
  }

  const identity = parseIdentity(readRequired(resolveInside(fixtureRoot, assertString(files.identityCandidates, "identity")), opened, parts))
  known.add(identity.lookupId)
  for (const candidate of identity.candidates) {
    known.add(candidate.candidateId)
    evidenceAt.set(candidate.candidateId, identity.evidenceAvailableAt)
  }
  const sole = identity.candidates.length === 1 ? identity.candidates[0] : null
  const identityOpen = Boolean(
    sole &&
    (sole.relationship === "sole" || sole.relationship === "alias") &&
    sole.provisionalAccountId.state === "value",
  )
  if (!identityOpen) {
    stopping = "blocked_identity"
    return finish(options, outputRoot, runIdentity(), opened, stopping, conversation, clock, windows, [], [], [], [], [], [], [], [], acts, applied, handoffWritten, urgentMessages, handoffId, identity, false, [])
  }

  const confirmation = acts.find((act) => act.action === "identity_confirmation") ?? null
  if (!confirmation || confirmation.targetId.state !== "value" || confirmation.targetId.value !== sole!.candidateId) {
    stopping = "playbook_activated"
    return finish(options, outputRoot, runIdentity(), opened, stopping, conversation, clock, windows, [], [], [], [], [], [], [], [], acts, applied, handoffWritten, urgentMessages, handoffId, identity, false, [])
  }
  checkAct(confirmation, known, clock, applied, superseded, semantic, evidenceAt)
  applied.push(confirmation)

  const loaded = loadScoped(fixtureRoot, files, opened, sole!.provisionalAccountId.state === "value" ? sole!.provisionalAccountId.value : "", new Set(conversation.messages.map((message) => message.messageId)), parts)
  for (const row of loaded.cases) {
    known.add(row.caseId)
    evidenceAt.set(row.caseId, row.evidenceAvailableAt)
  }
  for (const row of loaded.issues) {
    known.add(row.issueId)
    evidenceAt.set(row.issueId, row.evidenceAvailableAt)
  }
  for (const row of loaded.tags) {
    known.add(row.tagId)
    evidenceAt.set(row.tagId, row.evidenceAvailableAt)
  }
  for (const row of loaded.duplicates) {
    known.add(row.relationshipId)
    evidenceAt.set(row.relationshipId, row.evidenceAvailableAt)
  }
  for (const row of loaded.statuses) {
    known.add(row.updateId)
    evidenceAt.set(row.updateId, row.evidenceAvailableAt)
  }
  for (const row of loaded.contributions) {
    known.add(row.contributionId)
    evidenceAt.set(row.contributionId, row.evidenceAvailableAt)
  }
  for (const row of loaded.history) {
    known.add(row.historyId)
    evidenceAt.set(row.historyId, row.evidenceAvailableAt)
  }
  const qualificationId = "qualification-" + conversation.conversationId
  known.add(qualificationId)
  evidenceAt.set(qualificationId, clock.initialAssessmentAsOf)

  const visible = {
    cases: loaded.cases,
    issues: loaded.issues,
    tags: loaded.tags,
    caseRetrieval: loaded.caseRetrieval,
    jiraRetrieval: loaded.jiraRetrieval,
    jiraRead: loaded.jiraRead,
  }
  const conditions = evaluateConditions(visible, clock.initialAssessmentAsOf)
  const actions = generateActions(visible, clock.initialAssessmentAsOf)
  const owners = generateOwners(conversation.messages, loaded.issues.filter((row) => time(row.evidenceAvailableAt) <= time(clock.initialAssessmentAsOf)))
  for (const action of actions) {
    known.add(action.actionId)
    evidenceAt.set(action.actionId, clock.initialAssessmentAsOf)
  }
  for (const owner of owners) {
    known.add(owner.proposalId)
    evidenceAt.set(owner.proposalId, clock.initialAssessmentAsOf)
  }
  const recommendation = recommendationLine(conditions)

  const rest = acts
    .filter((act) => act.action !== "manual_activation" && act.action !== "identity_confirmation")
    .slice()
    .sort((a, b) => time(a.at) - time(b.at) || a.actId.localeCompare(b.actId))
  let formal = false
  let closed = false
  let standing = false
  const acceptedTargets = new Set<string>()
  const reviews = new Set<string>()
  const requiresFormal = new Set([
    "lead_acceptance", "support_acceptance", "date_confirmation",
    "technical_disposition_review", "satisfaction_review", "stakeholder_agreement",
    "closure", "standing_determination", "recurrence_disposition",
  ])
  for (const act of rest) {
    checkAct(act, known, clock, applied, superseded, semantic, evidenceAt)
    if (act.action === "urgent_handoff_acceptance" && !handoffWritten) throw new FixtureError("handoff acceptance has no handoff")
    if (requiresFormal.has(act.action) && !formal) throw new FixtureError("act is not valid before formal escalation")
    if (act.action === "formal_escalation_approval") {
      if (time(act.at) <= time(clock.initialAssessmentAsOf)) throw new FixtureError("formal approval is not after the assessment cutoff")
      formal = true
      stopping = "formal_active_simulated"
    } else if (act.action === "ownership_acceptance" || act.action === "ownership_exception") {
      if (act.targetId.state !== "value") throw new FixtureError("ownership act is missing a target")
      const target = act.targetId.value
      const caseRow = loaded.cases.find((row) => row.caseId === target)
      if (caseRow && caseRow.owner.state !== "null") throw new FixtureError("ownership act would rewrite a case owner")
      if (!caseRow && !actions.some((action) => action.actionId === target)) throw new FixtureError("ownership target is not a case or generated action")
      acceptedTargets.add(target)
    } else if (act.action === "date_confirmation") {
      const targetId = act.targetId
      if (targetId.state !== "value") throw new FixtureError("date confirmation is missing a target")
      const action = actions.find((item) => item.actionId === targetId.value)
      if (!action) throw new FixtureError("date confirmation target is not a generated action")
      const issue = loaded.issues.find((item) => item.issueId === action.sourceId)
      if (!issue || issue.deliveryDate.state !== "value") throw new FixtureError("a null or unknown delivery date cannot be confirmed")
    } else if (act.action === "technical_disposition_review" || act.action === "satisfaction_review" || act.action === "stakeholder_agreement") {
      if (time(act.at) <= time(clock.closureAssessmentAsOf)) throw new FixtureError("review is not after the readiness cutoff")
      reviews.add(act.action)
    } else if (act.action === "recurrence_disposition") {
      if (act.evidenceIds.length < 2) throw new FixtureError("recurrence needs two history records")
    } else if (act.action === "correction") {
      if (act.correctsActId.state !== "value") throw new FixtureError("correction is missing its target act")
    } else if (act.action === "closure") {
      const openActions = actions.filter((action) => !acceptedTargets.has(action.actionId))
      const nullCases = loaded.cases.filter((row) => row.owner.state === "null" && row.accountId === loaded.accountId && !acceptedTargets.has(row.caseId))
      if (reviews.size < 3 || openActions.length > 0 || nullCases.length > 0) {
        throw new FixtureError("closure prerequisites are not met")
      }
      closed = true
      stopping = "closed_simulated"
    } else if (act.action === "standing_determination") {
      if (!closed || !clock.standingAsOf || time(act.at) > time(clock.standingAsOf)) {
        throw new FixtureError("standing act is outside its cutoff")
      }
      standing = true
      stopping = "standing_simulated"
    }
    applied.push(act)
    if (act.correctsActId.state === "value") superseded.add(act.correctsActId.value)
  }
  if (!formal) stopping = "qualification_drafted"
  else if (reviews.size === 3 && !closed) stopping = "closure_review_simulated"
  else if (closed && !standing) stopping = "closed_simulated"

  return finish(options, outputRoot, runIdentity(), opened, stopping, conversation, clock, windows, loaded.cases, loaded.issues, loaded.tags, loaded.duplicates, loaded.statuses, loaded.contributions, loaded.history, loaded.coverage, acts, applied, handoffWritten, urgentMessages, handoffId, identity, true, actions, owners, conditions, recommendation, qualificationId, formal, closed, standing, acceptedTargets, loaded.accountId, loaded.caseRetrieval, loaded.jiraRead)
}

interface Loaded {
  cases: CaseRow[]
  issues: JiraRow[]
  tags: TagRow[]
  duplicates: DuplicateRow[]
  statuses: StatusRow[]
  contributions: ContributionRow[]
  history: HistoryRow[]
  coverage: string[]
  accountId: string
  caseRetrieval: string
  jiraRetrieval: string
  jiraRead: boolean
}

function loadScoped(dir: string, files: Record<string, unknown>, opened: string[], accountId: string, messageIds: Set<string>, parts: string[]): Loaded {
  const coverage: string[] = []
  const cases = readScoped(dir, files.cases, opened, coverage, "salesforce", parseCases, parts)
  const jira = readScoped(dir, files.jira, opened, coverage, "jira", parseJira, parts)
  const tags = readScoped(dir, files.tags, opened, coverage, "tags", parseTags, parts)
  const duplicates = readScoped(dir, files.duplicateRelationships, opened, coverage, "duplicates", parseDuplicates, parts)
  const statuses = readScoped(dir, files.statusUpdates, opened, coverage, "status", parseStatuses, parts)
  const contributions = readScoped(dir, files.contributions, opened, coverage, "contributions", parseContributions, parts)
  const history = readScoped(dir, files.sourceHistory, opened, coverage, "history", parseHistory, parts)
  const visibleCases = (cases?.cases ?? []).filter((row) => row.accountId === accountId)
  const excludedCases = (cases?.cases ?? []).filter((row) => row.accountId !== accountId)
  const excluded = excludedCases.map((row) => row.caseId)
  if (excluded.length > 0) coverage.push("excluded other-account cases " + excluded.sort().join(", "))
  const visibleIssues = (jira?.issues ?? []).filter((row) => row.accountId === accountId)
  const caseIds = new Set(visibleCases.map((row) => row.caseId))
  const issueIds = new Set(visibleIssues.map((row) => row.issueId))
  const foreign = new Set(excluded.concat(excludedCases.map((row) => row.accountId)))
  const inScope = (targetType: string, targetId: string) => {
    if (targetType === "message") return messageIds.has(targetId)
    if (targetType === "case") return caseIds.has(targetId)
    if (targetType === "jira") return issueIds.has(targetId)
    return false
  }
  const visibleTags = (tags ?? []).filter((row) => {
    if (inScope(row.targetType, row.targetId)) return true
    coverage.push("excluded cross-account tag " + row.tagId)
    return false
  })
  const visibleStatuses = (statuses ?? []).filter((row) => {
    if (inScope(row.targetType, row.targetId)) return true
    coverage.push("excluded cross-account status " + row.updateId)
    return false
  })
  const visibleContributions = (contributions ?? []).filter((row) => {
    if (messageIds.has(row.sourceId) || caseIds.has(row.sourceId) || issueIds.has(row.sourceId)) return true
    coverage.push("excluded cross-account contribution " + row.contributionId)
    return false
  })
  const visibleHistory = (history ?? []).filter((row) => {
    const blob = row.historyId + " " + row.theme + " " + row.citation
    for (const token of foreign) {
      if (blob.indexOf(token) !== -1) {
        coverage.push("excluded cross-account history " + row.historyId)
        return false
      }
    }
    return true
  })
  const seenHistory = new Set<string>()
  for (const row of visibleHistory) {
    const stamp = row.formalApprovalAt.state === "value" ? row.formalApprovalAt.value : row.eventAt
    const key = row.kind + "|" + stamp + "|" + row.theme
    if (seenHistory.has(key)) throw new FixtureError("duplicate historical record")
    seenHistory.add(key)
  }
  return {
    cases: visibleCases,
    issues: visibleIssues,
    tags: visibleTags,
    duplicates: (duplicates ?? []).filter((row) => fictionalDuplicateOk(row, visibleCases)),
    statuses: visibleStatuses,
    contributions: visibleContributions,
    history: visibleHistory,
    coverage,
    accountId,
    caseRetrieval: cases ? textState(cases.retrievalScope) : "unknown",
    jiraRetrieval: jira ? textState(jira.retrievalScope) : "unknown",
    jiraRead: Boolean(jira),
  }
}

function fictionalDuplicateOk(row: DuplicateRow, cases: CaseRow[]): boolean {
  if (row.basis === "explicit_source") return true
  if (row.basis !== "fictional_matching_rule" || row.ruleId.state !== "value" || row.ruleId.value !== "MATCH-FICTION-1") return false
  const left = cases.find((item) => item.caseId === row.leftId)
  const right = cases.find((item) => item.caseId === row.rightId)
  if (!left || !right) return false
  return left.site.state === "value" && right.site.state === "value" && left.site.value === right.site.value &&
    left.symptomWindow.state === "value" && right.symptomWindow.state === "value" && left.symptomWindow.value === right.symptomWindow.value
}

function textState(value: string | { state: string }): string {
  return typeof value === "string" ? value : value.state
}

function finish(
  options: RunOptions,
  outputRoot: string,
  runId: string,
  opened: string[],
  stopping: string,
  conversation: Conversation,
  clock: Clock,
  windows: WindowRow[],
  cases: CaseRow[],
  issues: JiraRow[],
  tags: TagRow[],
  duplicates: DuplicateRow[],
  statuses: StatusRow[],
  contributions: ContributionRow[],
  history: HistoryRow[],
  coverage: string[],
  acts: Act[],
  applied: Act[],
  handoffWritten: boolean,
  urgentMessages: Conversation["messages"],
  handoffId: string,
  identity: IdentityFile | null,
  discovered: boolean,
  actions: ActionProposal[] = [],
  owners = generateOwners([], []),
  conditions = [] as ReturnType<typeof evaluateConditions>,
  recommendation = "No recommendation — human determination required.",
  qualificationId = "",
  formal = false,
  closed = false,
  standing = false,
  acceptedTargets = new Set<string>(),
  accountId = "",
  caseRetrieval = "unknown",
  jiraRead = false,
): RunResult {
  const outDir = prepareOutDir(outputRoot, runId)
  const asOf = (cutoff: string, stamp: string) => time(stamp) <= time(cutoff)
  const sourceFormal = history.filter((row) => row.kind === "formal")
  const banner = "FICTIONAL DATA. Not a live escalation. Gate 2 is open. Ken's reported clearance is concept endorsement only. Classification does not authorize a transition."
  const files: Record<string, string> = {}
  files["activation.md"] = lines("Activation", [
    banner,
    "",
    ...bullet([
      "Preliminary coordination is separate from activation.",
      "Activated: " + (applied.some((act) => act.action === "manual_activation") ? "fictional simulation" : "not activated"),
      "Formal escalation approval is a different event: " + (formal ? "simulated later" : "not recorded"),
      "Activation does not change the source-evidence formal count.",
      "Conversation " + conversation.conversationId + " label " + envText(conversation.referenceLabel),
      "Activated at " + clock.activatedAt,
      "Production authority unresolved (MG-9, O-001).",
    ]),
  ])
  files["urgent-handoff.md"] = lines("Urgent handoff", [
    banner,
    "",
    handoffWritten
      ? "Handoff " + handoffId + " uses only conversation messages: " + urgentMessages.map((m) => m.messageId).join(", ")
      : "No pre-identity handoff was written.",
    "Procedure name: unresolved (MG-3).",
    "Qualification did not gate this handoff.",
    "Salesforce cases were not read for this handoff.",
  ])
  const assessmentCases = cases.filter((row) => asOf(clock.initialAssessmentAsOf, row.evidenceAvailableAt))
  const assessmentIssues = issues.filter((row) => asOf(clock.initialAssessmentAsOf, row.evidenceAvailableAt))
  const assessmentStatus = statuses.filter((row) => asOf(clock.initialAssessmentAsOf, row.evidenceAvailableAt))
  files["assessment.md"] = lines("Initial assessment", [
    banner,
    "",
    "Cutoff " + clock.initialAssessmentAsOf + ". Activation " + clock.activatedAt + " is a different clock.",
    "",
    ...bullet([
      "Account " + (accountId || "not confirmed"),
      "Cause: unknown unless a record states it.",
      "Impact: " + assessmentCases.map((row) => row.caseId + " " + envText(row.impact)).join("; "),
      "Decider: unresolved (O-001).",
    ]),
    "",
    "## Conditions",
    "",
    ...conditionBlock(conditions),
    "",
    "Recommendation: " + recommendation,
    "",
    "## Records visible at the cutoff",
    "",
    ...bullet(conversation.messages.filter((row) => asOf(clock.initialAssessmentAsOf, row.evidenceAvailableAt)).map((row) => row.messageId + " quoted " + envText(row.text))),
    ...bullet(assessmentCases.map((row) => row.caseId + " impact " + envText(row.impact) + " note " + envText(row.noteText))),
    ...bullet(assessmentIssues.map((row) => row.issueId + " class " + envText(row.class) + " delivery " + envText(row.deliveryDate) + " resolution " + envText(row.resolutionEvidence))),
    ...bullet(assessmentStatus.map((row) => row.updateId + " " + envText(row.statement))),
  ])
  files["qualification.md"] = lines("Qualification", [
    banner,
    "",
    "Record " + (qualificationId || "not drafted"),
    "Production decider: unresolved (O-001, MG-1).",
    "QS-FICTION-1 is a fictional simulation rule, not a production policy.",
    "",
    ...conditionBlock(conditions),
    "",
    "Recommendation: " + recommendation,
  ])
  files["cases.md"] = lines("Salesforce cases", [
    banner,
    "",
    "Documentation sufficiency: unresolved (MG-5). No sufficiency flag is emitted.",
    "",
    ...bullet(cases.map((row) => row.caseId + " owner " + envText(row.owner) + " troubleshooting " + envText(row.troubleshooting) + " scope " + envText(row.scope))),
    "",
    "Duplicate relationships kept: " + (duplicates.map((row) => row.relationshipId + " " + row.leftId + " " + row.rightId).join("; ") || "none"),
  ])
  files["jira.md"] = lines("Jira", [
    banner,
    "",
    ...bullet(issues.map((row) => row.issueId + " class " + envText(row.class) + " delivery " + envText(row.deliveryDate) + " commitment " + envText(row.deliveryCommitment) + " resolution " + envText(row.resolutionEvidence) + ". A delivery date is not a resolution.")),
    "",
    ...bullet(statuses.filter((row) => row.targetType === "jira").map((row) => row.updateId + " available " + row.evidenceAvailableAt + " " + envText(row.statement) + " delivery " + envText(row.deliveryDate))),
  ])
  files["ownership.md"] = lines("Ownership proposals", [
    banner,
    "",
    "Technical Support is an explicit proposal. Confirmation is a separate fictional act and does not write the case.",
    "",
    ...bullet(owners.map((owner) => owner.role + " proposal " + owner.proposalId + " evidence " + owner.evidenceIds.join(", "))),
  ])
  files["actions.md"] = lines("Generated actions", [
    banner,
    "",
    "These actions were derived from source records. The fixture did not supply this plan.",
    "Track is independent of severity. One source may have more than one action.",
    "",
    ...actionBlock(actions),
  ])
  files["progress.md"] = lines("Progress draft", [
    banner,
    "",
    "Cutoff " + clock.progressReportAsOf + ". This draft is not posted.",
    "Sender: unresolved (MG-4). Audience: unresolved (MG-4). Cadence: unresolved (MG-4).",
    "",
    ...bullet(statuses.filter((row) => asOf(clock.progressReportAsOf, row.evidenceAvailableAt)).map((row) => row.updateId + " " + envText(row.statement) + " delivery " + envText(row.deliveryDate))),
  ])
  files["ledger.md"] = lines("Activity and contribution ledger", [
    banner,
    "",
    "Contributions list role, action, decision, and outcome. They do not order people or infer that an absent role failed to act.",
    "",
    ...bullet(contributions.map((row) => row.actorRole + " role " + envText(row.role) + " action " + envText(row.action) + " decision " + envText(row.decision) + " outcome " + envText(row.outcome) + " source " + row.sourceId)),
    contributions.length === 0 ? "No contribution rows were supplied." : "",
  ])
  files["audit.md"] = lines("Audit events", [
    banner,
    "",
    ...bullet(applied.map((act) => "Template G. Action " + act.action + ". Approver: unset. Status: fictional simulation, not an approval. Act " + act.actId + " at " + act.at + ".")),
  ])
  const corrections = applied.filter((act) => act.action === "correction")
  files["corrections.md"] = lines("Corrections", [
    banner,
    "",
    corrections.length === 0 ? "No corrections." : corrections.map((act) => "Template H. Corrects " + envText(act.correctsActId) + ". Original kept. Access policy unresolved (O-005).").join("\n"),
  ])
  const readinessReviews = applied.filter((act) => ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].indexOf(act.action) !== -1 && asOf(clock.closureAssessmentAsOf, act.at))
  files["closure-readiness.md"] = lines("Closure readiness", [
    banner,
    "",
    "Cutoff " + clock.closureAssessmentAsOf + ". Later closure reviews are not included.",
    "Production closure authority: unresolved (O-001).",
    "Ready: no. Reviews visible at this cutoff: " + (readinessReviews.map((act) => act.action).join(", ") || "none") + ".",
    "This file is not the final closure report.",
  ])
  const finalReviews = applied.filter((act) => ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].indexOf(act.action) !== -1 && asOf(clock.finalReportAsOf, act.at))
  if (formal) files["closure-report.md"] = lines(closed ? "Final escalation report" : "Draft final escalation report", [
    banner,
    "",
    closed
      ? "Cutoff " + clock.finalReportAsOf + ". Production closure: unresolved. Simulated closure: recorded as fiction. This is not a completed production closure. Archive reference: unresolved (SR-014, O-004)."
      : "DRAFT. Closure is not complete. This file does not record closure. Cutoff " + clock.finalReportAsOf + ". Archive reference: unresolved (SR-014, O-004).",
    "",
    "## 1. Executive summary",
    "",
    "Production closure: unresolved. Simulated closure: " + (closed ? "recorded as fiction" : "not recorded") + ".",
    "",
    "## 2. Agency and impact",
    "",
    "Account " + (accountId || "unconfirmed") + ". Impact remains cited or unknown.",
    "",
    "## 3. Initial and final conditions",
    "",
    "Initial cutoff " + clock.initialAssessmentAsOf + ". Final cutoff " + clock.finalReportAsOf + ".",
    "",
    "## 4. Stakeholders",
    "",
    ...bullet(owners.map((owner) => owner.role)),
    "",
    "## 5. Technical findings",
    "",
    "A confirmed delivery date is not a confirmed resolution.",
    "",
    "## 6. Salesforce dispositions",
    "",
    "The playbook wrote no source record. Null owners stay null.",
    "",
    "## 7. Jira and dependencies",
    "",
    ...bullet(statuses.filter((row) => asOf(clock.finalReportAsOf, row.evidenceAvailableAt)).map((row) => row.updateId + " " + envText(row.statement))),
    "",
    "## 8. Timeline",
    "",
    "Activation, assessment cutoff, formal approval, readiness, and final report are separate.",
    "",
    "## 9. Contributions",
    "",
    "See ledger. No rank and no inference that an absent role failed to act.",
    "",
    "## 10. Remaining commitments",
    "",
    ...bullet(actions.map((action) => action.actionId + " track " + action.track)),
    "",
    "## 11. Closure reviews",
    "",
    finalReviews.length === 0 ? "No reviews at or before the final cutoff." : finalReviews.map((act) => act.action + " at " + act.at).join(", "),
    "",
    "## 12. Standing",
    "",
    "Not included in this cutoff. A later determination, if any, is only in standing.md under standingAsOf.",
    "",
    "## 13. History",
    "",
    "See history.md. The source-evidence count is separate from the simulated count.",
    "",
    "## 14. Sources and conflicts",
    "",
    "Conflicts are kept. Unknown stays unknown.",
    "",
    "## 15. Reviewers and archive",
    "",
    "Archive reference: unresolved (SR-014).",
  ])
  files["standing.md"] = lines("Standing", [
    banner,
    "",
    clock.standingAsOf
      ? "Cutoff " + clock.standingAsOf + ". Simulated determination: " + (standing ? "fictional simulation" : "not recorded") + "."
      : "standingAsOf is absent. No standing output is authorized.",
    "Production standing: unresolved (MG-8). Score: none.",
    "Closing an escalation does not set production standing.",
  ])
  const window = windows[0]
  const inWindow = (row: HistoryRow) => {
    const stamp = row.formalApprovalAt.state === "value" ? row.formalApprovalAt.value : row.eventAt
    return time(stamp) > time(window.startExclusive) && time(stamp) <= time(window.endInclusive)
  }
  const cited = (row: HistoryRow) => row.coverageNote === "cited"
  const verifiedFormal = sourceFormal.filter(cited)
  const unverifiedFormal = sourceFormal.filter((row) => !cited(row))
  const sourceMin = verifiedFormal.filter(inWindow).length
  const simulatedRows = formal
    ? verifiedFormal.concat([{
      historyId: "simulated-formal-" + conversation.conversationId,
      kind: "formal",
      formalApprovalAt: { state: "value" as const, value: applied.find((act) => act.action === "formal_escalation_approval")?.at ?? clock.finalReportAsOf },
      eventAt: clock.finalReportAsOf,
      evidenceAvailableAt: clock.finalReportAsOf,
      theme: "simulated",
      citation: "simulation",
      coverageNote: "cited",
    }])
    : verifiedFormal
  const simulatedMin = simulatedRows.filter(inWindow).length
  files["history.md"] = lines("History", [
    banner,
    "",
    "Source-evidence known minimum in the illustration window: " + sourceMin + ". This is a count of verified fictional records, not an annual total.",
    "Simulated known minimum in the same window: " + simulatedMin + ".",
    "Actual annual total: unresolved (MG-7).",
    "Coverage: " + envText(window.coverage) + ". Unknown coverage is not zero.",
    "Counting convention: unresolved (MG-7, O-007).",
    "Verified source records remain: " + (verifiedFormal.map((row) => row.historyId).sort().join(", ") || "none") + ".",
    "Unverified historical records are not counted: " + (unverifiedFormal.map((row) => row.historyId).sort().join(", ") || "none") + ".",
    "A simulated formal approval does not modify the source-evidence count.",
  ])
  files["sources.md"] = lines("Sources", [
    banner,
    "",
    "Vortex: not called. Capability: unknown (SR-006).",
    "Retrieval identity: unresolved (SR-013).",
    "Case retrieval: " + caseRetrieval + ". Jira read: " + (jiraRead ? "yes" : "no") + ".",
    ...bullet(coverage.length ? coverage : ["No extra coverage notes."]),
    "Discovered: " + (discovered ? "yes" : "no") + ".",
  ])
  const activated = applied.some((act) => act.action === "manual_activation")
  const allow = new Set<string>(["activation.md", "sources.md"])
  if (activated) {
    allow.add("urgent-handoff.md")
    allow.add("audit.md")
  }
  if (discovered) {
    for (const name of ["assessment.md", "qualification.md", "cases.md", "jira.md", "ownership.md", "actions.md", "progress.md", "ledger.md", "corrections.md", "history.md"]) {
      allow.add(name)
    }
  }
  if (formal) {
    allow.add("closure-readiness.md")
    allow.add("closure-report.md")
  }
  if (closed) allow.add("standing.md")
  for (const name of Object.keys(files)) {
    if (!allow.has(name)) delete files[name]
  }
  const reportNames = Object.keys(files).sort()
  const index = [
    "# Run index",
    "",
    banner,
    "",
    "Run id: " + runId + ". This is not an escalation id (MG-14).",
    "Stopping point: " + stopping,
    "Unresolved decisions: " + UNRESOLVED_DECISIONS.join(", "),
    "Measurement methods and organizational targets remain unresolved (MG-12).",
    "",
    "## Reports",
    "",
    ...reportNames.map((name) => "- " + name),
    "",
  ].join("\n")
  for (const name of reportNames) fs.writeFileSync(path.join(outDir, name), files[name])
  fs.writeFileSync(path.join(outDir, "index.md"), index)
  fs.writeFileSync(path.join(outDir, "state.json"), canonicalize({
    runId,
    stoppingPoint: stopping,
    fictional: true,
    productionDecider: { state: "unresolved", decisionId: "O-001" },
    sourceMinimum: sourceMin,
    simulatedMinimum: simulatedMin,
    recommendation,
    actionIds: actions.map((action) => action.actionId),
  }))
  return {
    ok: true,
    errors: [],
    opened,
    outDir,
    runId,
    stoppingPoint: stopping,
    unresolved: UNRESOLVED_DECISIONS.slice(),
    files: reportNames.concat(["index.md", "state.json"]),
  }
}

function checkAct(act: Act, known: Set<string>, clock: Clock, applied: Act[], superseded: Set<string>, semantic: Set<string>, evidenceAt: Map<string, string>): void {
  if (act.fictionalSimulation !== true) throw new FixtureError("act is not a fictional simulation")
  const allowed = ALLOWED[act.action]
  if (!allowed) throw new FixtureError("act action is invalid")
  if (allowed.indexOf(act.actorRole) === -1) throw new FixtureError("act role is not allowed")
  for (const id of act.evidenceIds) {
    if (!known.has(id)) throw new FixtureError("act evidence is not available")
    const available = evidenceAt.get(id)
    if (available && time(available) > time(act.at)) throw new FixtureError("act evidence is newer than the act")
  }
  const target = act.targetId.state === "value" ? act.targetId.value : "none"
  const key = act.action + "|" + act.targetType + "|" + target
  if (!superseded.has(act.actId) && semantic.has(key) && act.action !== "correction") {
    throw new FixtureError("duplicate semantic event")
  }
  semantic.add(key)
  if (applied.some((prev) => time(prev.at) > time(act.at))) throw new FixtureError("act is out of order")
  if (act.action === "manual_activation" || act.action === "identity_confirmation" || act.action === "formal_escalation_approval") {
    if (time(act.at) < time(clock.activatedAt) && act.action !== "manual_activation") {
      throw new FixtureError("act is before activation")
    }
  }
}

function readRequired(file: string, opened: string[], parts: string[]): unknown {
  opened.push(file)
  if (!fs.existsSync(file)) throw new FixtureError("required file is missing")
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    throw new FixtureError("malformed JSON")
  }
  tripwire(parsed)
  parts.push(canonicalize(parsed))
  return parsed
}

function readScoped<T>(dir: string, rel: unknown, opened: string[], coverage: string[], source: string, parse: (value: unknown) => T, parts: string[]): T | null {
  const file = resolveInside(dir, assertString(rel, "path"))
  opened.push(file)
  if (!fs.existsSync(file)) {
    coverage.push(source + " coverage failure: file absent")
    parts.push(canonicalize({ source, state: "absent" }))
    return null
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    tripwire(parsed)
    parts.push(canonicalize(parsed))
    return parse(parsed)
  } catch (error) {
    if (error instanceof FixtureError) throw error
    if (error instanceof Error && error.message === "tripwire rejected a fixture value") throw error
    throw new FixtureError("malformed source record")
  }
}

function assertSafeRunId(runId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(runId) || runId.indexOf("..") !== -1) {
    throw new FixtureError("run id is not safe")
  }
  return runId
}

function fixtureRootOf(input: string): string {
  const resolved = path.resolve(input)
  if (!fs.existsSync(resolved)) throw new FixtureError("fixture directory is missing")
  const real = fs.realpathSync(resolved)
  if (!fs.statSync(real).isDirectory()) throw new FixtureError("fixture path is not a directory")
  return real
}

function outputRootOf(input: string, fixtureRoot: string): string {
  if (input.length === 0) throw new FixtureError("output root is missing")
  const resolved = path.resolve(input)
  const overlaps = resolved === fixtureRoot || resolved.startsWith(fixtureRoot + path.sep) || fixtureRoot.startsWith(resolved + path.sep)
  if (overlaps) throw new FixtureError("output root overlaps the fixture directory")
  return resolved
}

function resolveInside(rootReal: string, rel: string): string {
  if (path.isAbsolute(rel) || rel.indexOf("\0") !== -1) throw new FixtureError("fixture path is not authorized")
  const parts = rel.split(/[\\/]+/)
  if (parts.length === 0 || parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new FixtureError("fixture path escapes the fixture directory")
  }
  const resolved = path.resolve(rootReal, rel)
  const relative = path.relative(rootReal, resolved)
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new FixtureError("fixture path escapes the fixture directory")
  if (fs.existsSync(resolved)) {
    const real = fs.realpathSync(resolved)
    const relReal = path.relative(rootReal, real)
    if (relReal.startsWith("..") || path.isAbsolute(relReal)) throw new FixtureError("symbolic link escapes the fixture directory")
  }
  return resolved
}

const REPORT_FILES = new Set([
  "activation.md", "urgent-handoff.md", "assessment.md", "qualification.md", "cases.md", "jira.md",
  "ownership.md", "actions.md", "progress.md", "ledger.md", "audit.md", "corrections.md",
  "closure-readiness.md", "closure-report.md", "standing.md", "history.md", "sources.md", "index.md", "state.json",
])

function prepareOutDir(outputRoot: string, runId: string): string {
  fs.mkdirSync(outputRoot, { recursive: true })
  const rootReal = fs.realpathSync(outputRoot)
  const outDir = path.resolve(rootReal, runId)
  if (path.relative(rootReal, outDir) !== runId) throw new FixtureError("output path escapes the authorized output root")
  if (fs.existsSync(outDir)) {
    const real = fs.realpathSync(outDir)
    if (path.relative(rootReal, real) !== runId) throw new FixtureError("symbolic link escapes the authorized output root")
    for (const entry of fs.readdirSync(real)) {
      if (!REPORT_FILES.has(entry)) throw new FixtureError("output directory is not an authorized report directory")
    }
  }
  fs.mkdirSync(outDir, { recursive: true })
  const created = fs.realpathSync(outDir)
  if (path.relative(rootReal, created) !== runId) throw new FixtureError("symbolic link escapes the authorized output root")
  return created
}

function parseConversation(value: unknown): Conversation {
  if (!isObject(value)) throw new FixtureError("conversation malformed")
  assertOnly(value, ["conversationId", "referenceLabel", "messages"], "conversation")
  if (!Array.isArray(value.messages)) throw new FixtureError("messages missing")
  const messages = value.messages.map((item, index) => {
    if (!isObject(item)) throw new FixtureError("message malformed")
    assertOnly(item, ["messageId", "eventAt", "evidenceAvailableAt", "speakerRole", "text", "operationalUrgency"], "message")
    const urgency = item.operationalUrgency
    const operational = urgency === "operational" || urgency === "not_operational" ? urgency : envelope(urgency, "urgency")
    return {
      messageId: assertString(item.messageId, "messageId"),
      eventAt: assertTimestamp(item.eventAt, "eventAt"),
      evidenceAvailableAt: assertTimestamp(item.evidenceAvailableAt, "evidenceAvailableAt"),
      speakerRole: role(item.speakerRole, "speakerRole " + index),
      text: assertString(item.text, "text"),
      operationalUrgency: operational,
    }
  })
  unique(messages.map((m) => m.messageId), "messages")
  return {
    conversationId: assertString(value.conversationId, "conversationId"),
    referenceLabel: assertString(value.referenceLabel, "referenceLabel"),
    messages,
  }
}

function parseClock(value: unknown): Clock {
  if (!isObject(value)) throw new FixtureError("clock malformed")
  const keys = ["activatedAt", "initialAssessmentAsOf", "progressReportAsOf", "closureAssessmentAsOf", "finalReportAsOf"]
  if (Object.prototype.hasOwnProperty.call(value, "standingAsOf")) keys.push("standingAsOf")
  assertOnly(value, keys, "clock")
  const clock: Clock = {
    activatedAt: assertTimestamp(value.activatedAt, "activatedAt"),
    initialAssessmentAsOf: assertTimestamp(value.initialAssessmentAsOf, "initialAssessmentAsOf"),
    progressReportAsOf: assertTimestamp(value.progressReportAsOf, "progressReportAsOf"),
    closureAssessmentAsOf: assertTimestamp(value.closureAssessmentAsOf, "closureAssessmentAsOf"),
    finalReportAsOf: assertTimestamp(value.finalReportAsOf, "finalReportAsOf"),
  }
  if (value.standingAsOf !== undefined) clock.standingAsOf = assertTimestamp(value.standingAsOf, "standingAsOf")
  if (!(time(clock.activatedAt) < time(clock.initialAssessmentAsOf) &&
    time(clock.initialAssessmentAsOf) <= time(clock.progressReportAsOf) &&
    time(clock.progressReportAsOf) <= time(clock.closureAssessmentAsOf) &&
    time(clock.closureAssessmentAsOf) < time(clock.finalReportAsOf))) {
    throw new FixtureError("clock order is invalid")
  }
  if (clock.standingAsOf && !(time(clock.standingAsOf) > time(clock.finalReportAsOf))) {
    throw new FixtureError("standing cutoff is invalid")
  }
  return clock
}

function parseWindows(value: unknown): WindowRow[] {
  if (!isObject(value) || !Array.isArray(value.windows)) throw new FixtureError("windows malformed")
  assertOnly(value, ["windows"], "windows file")
  return value.windows.map((item) => {
    if (!isObject(item)) throw new FixtureError("window malformed")
    assertOnly(item, ["windowId", "label", "productionCountingConvention", "startExclusive", "endInclusive", "coverage"], "window")
    if (item.label !== "illustration") throw new FixtureError("window label is invalid")
    const coverage = typeof item.coverage === "string" ? enumValue(item.coverage, ["complete", "partial"], "coverage") : envelope(item.coverage, "coverage")
    return {
      windowId: assertString(item.windowId, "windowId"),
      label: "illustration",
      productionCountingConvention: envelope(item.productionCountingConvention, "counting"),
      startExclusive: assertTimestamp(item.startExclusive, "startExclusive"),
      endInclusive: assertTimestamp(item.endInclusive, "endInclusive"),
      coverage,
    }
  })
}

function parseActs(value: unknown): Act[] {
  if (!isObject(value) || !Array.isArray(value.acts)) throw new FixtureError("acts malformed")
  assertOnly(value, ["acts"], "acts file")
  const acts = value.acts.map((item) => {
    if (!isObject(item)) throw new FixtureError("act malformed")
    assertOnly(item, ["actId", "action", "actorRole", "at", "evidenceIds", "fictionalSimulation", "correctsActId", "targetId", "targetType"], "act")
    if (item.fictionalSimulation !== true) throw new FixtureError("act is not a fictional simulation")
    return {
      actId: assertString(item.actId, "actId"),
      action: assertString(item.action, "action"),
      actorRole: role(item.actorRole, "actorRole"),
      at: assertTimestamp(item.at, "act time"),
      evidenceIds: stringList(item.evidenceIds, "evidenceIds"),
      fictionalSimulation: true as const,
      correctsActId: envelope(item.correctsActId, "correctsActId"),
      targetId: envelope(item.targetId, "targetId"),
      targetType: assertString(item.targetType, "targetType"),
    }
  })
  unique(acts.map((act) => act.actId), "acts")
  return acts
}

function parseIdentity(value: unknown): IdentityFile {
  if (!isObject(value)) throw new FixtureError("identity malformed")
  assertOnly(value, ["lookupId", "queryLabel", "evidenceAvailableAt", "candidates"], "identity")
  if (!Array.isArray(value.candidates)) throw new FixtureError("candidates missing")
  const candidates = value.candidates.map((item) => {
    if (!isObject(item)) throw new FixtureError("candidate malformed")
    assertOnly(item, ["candidateId", "label", "provisionalAccountId", "relationship"], "candidate")
    const relationship = typeof item.relationship === "string"
      ? enumValue(item.relationship, ["sole", "alias", "parent", "child"], "relationship")
      : envelope(item.relationship, "relationship")
    return {
      candidateId: assertString(item.candidateId, "candidateId"),
      label: assertString(item.label, "label"),
      provisionalAccountId: envelope(item.provisionalAccountId, "account"),
      relationship,
    }
  })
  unique(candidates.map((c) => c.candidateId), "candidates")
  return {
    lookupId: assertString(value.lookupId, "lookupId"),
    queryLabel: assertString(value.queryLabel, "queryLabel"),
    evidenceAvailableAt: assertTimestamp(value.evidenceAvailableAt, "identity evidence"),
    candidates,
  }
}

function parseCases(value: unknown): CaseFile {
  if (!isObject(value) || !Array.isArray(value.cases)) throw new FixtureError("cases malformed")
  assertOnly(value, ["retrievalScope", "cases"], "cases file")
  const retrieval = typeof value.retrievalScope === "string" ? enumValue(value.retrievalScope, ["complete"], "retrieval") : envelope(value.retrievalScope, "retrieval")
  const cases = value.cases.map((item) => {
    if (!isObject(item)) throw new FixtureError("case malformed")
    assertOnly(item, ["caseId", "accountId", "status", "owner", "eventAt", "evidenceAvailableAt", "lastNoteAt", "noteText", "impact", "troubleshooting", "relatedIds", "site", "symptomWindow", "scope", "severity"], "case")
    const status = typeof item.status === "string" ? enumValue(item.status, ["open", "closed"], "status") : envelope(item.status, "status")
    const troubleshooting = typeof item.troubleshooting === "string" ? enumValue(item.troubleshooting, ["present", "empty"], "troubleshooting") : envelope(item.troubleshooting, "troubleshooting")
    const scope = typeof item.scope === "string" ? enumValue(item.scope, ["in_escalation", "routine"], "scope") : envelope(item.scope, "scope")
    const severity = typeof item.severity === "string" ? enumValue(item.severity, ["urgent", "high", "medium", "low"], "severity") : envelope(item.severity, "severity")
    return {
      caseId: assertString(item.caseId, "caseId"),
      accountId: assertString(item.accountId, "accountId"),
      status, owner: envelope(item.owner, "owner"),
      eventAt: assertTimestamp(item.eventAt, "case event"),
      evidenceAvailableAt: assertTimestamp(item.evidenceAvailableAt, "case evidence"),
      lastNoteAt: envelope(item.lastNoteAt, "lastNoteAt"),
      noteText: envelope(item.noteText, "noteText"),
      impact: envelope(item.impact, "impact"),
      troubleshooting, relatedIds: stringList(item.relatedIds, "relatedIds"),
      site: envelope(item.site, "site"),
      symptomWindow: envelope(item.symptomWindow, "symptomWindow"),
      scope, severity,
    }
  })
  unique(cases.map((row) => row.caseId), "cases")
  return { retrievalScope: retrieval, cases }
}

function parseJira(value: unknown): JiraFile {
  if (!isObject(value) || !Array.isArray(value.issues)) throw new FixtureError("jira malformed")
  assertOnly(value, ["retrievalScope", "issues"], "jira file")
  const retrieval = typeof value.retrievalScope === "string" ? enumValue(value.retrievalScope, ["complete"], "jira retrieval") : envelope(value.retrievalScope, "jira retrieval")
  const issues = value.issues.map((item) => {
    if (!isObject(item)) throw new FixtureError("jira row malformed")
    assertOnly(item, ["issueId", "accountId", "summary", "class", "workaroundText", "deliveryDate", "deliveryCommitment", "resolutionEvidence", "contactRole", "relatedIds", "eventAt", "evidenceAvailableAt", "severity"], "jira")
    const klass = typeof item.class === "string" ? enumValue(item.class, ["documented_bug", "suspected_bug", "enhancement", "explicitly_not_a_defect"], "class") : envelope(item.class, "class")
    const commitment = typeof item.deliveryCommitment === "string" ? enumValue(item.deliveryCommitment, ["proposed", "confirmed"], "commitment") : envelope(item.deliveryCommitment, "commitment")
    const resolution = typeof item.resolutionEvidence === "string" ? enumValue(item.resolutionEvidence, ["none", "cited"], "resolution") : envelope(item.resolutionEvidence, "resolution")
    const severity = typeof item.severity === "string" ? enumValue(item.severity, ["urgent", "high", "medium", "low"], "jira severity") : envelope(item.severity, "jira severity")
    return {
      issueId: assertString(item.issueId, "issueId"),
      accountId: assertString(item.accountId, "jira account"),
      summary: assertString(item.summary, "summary"),
      class: klass,
      workaroundText: envelope(item.workaroundText, "workaround"),
      deliveryDate: envelope(item.deliveryDate, "deliveryDate"),
      deliveryCommitment: commitment,
      resolutionEvidence: resolution,
      contactRole: envelope(item.contactRole, "contactRole"),
      relatedIds: stringList(item.relatedIds, "jira related"),
      eventAt: assertTimestamp(item.eventAt, "jira event"),
      evidenceAvailableAt: assertTimestamp(item.evidenceAvailableAt, "jira evidence"),
      severity,
    }
  })
  unique(issues.map((row) => row.issueId), "jira")
  return { retrievalScope: retrieval, issues }
}

function parseTags(value: unknown): TagRow[] {
  if (!isObject(value) || !Array.isArray(value.tags)) throw new FixtureError("tags malformed")
  assertOnly(value, ["tags"], "tags file")
  const tags = value.tags.map((item) => {
    if (!isObject(item)) throw new FixtureError("tag malformed")
    assertOnly(item, ["tagId", "targetType", "targetId", "tag", "appliedBy", "eventAt", "evidenceAvailableAt"], "tag")
    return {
      tagId: assertString(item.tagId, "tagId"),
      targetType: enumValue(item.targetType, ["message", "case", "jira"], "targetType"),
      targetId: assertString(item.targetId, "targetId"),
      tag: assertString(item.tag, "tag"),
      appliedBy: enumValue(item.appliedBy, ["source", "explicit_negative"], "appliedBy"),
      eventAt: assertTimestamp(item.eventAt, "tag event"),
      evidenceAvailableAt: assertTimestamp(item.evidenceAvailableAt, "tag evidence"),
    }
  })
  unique(tags.map((row) => row.tagId), "tags")
  return tags
}

function parseDuplicates(value: unknown): DuplicateRow[] {
  if (!isObject(value) || !Array.isArray(value.relationships)) throw new FixtureError("duplicates malformed")
  assertOnly(value, ["relationships"], "duplicates file")
  const rows = value.relationships.map((item) => {
    if (!isObject(item)) throw new FixtureError("duplicate malformed")
    assertOnly(item, ["relationshipId", "leftId", "rightId", "basis", "ruleId", "eventAt", "evidenceAvailableAt"], "duplicate")
    return {
      relationshipId: assertString(item.relationshipId, "relationshipId"),
      leftId: assertString(item.leftId, "leftId"),
      rightId: assertString(item.rightId, "rightId"),
      basis: enumValue(item.basis, ["explicit_source", "fictional_matching_rule"], "basis"),
      ruleId: envelope(item.ruleId, "ruleId"),
      eventAt: assertTimestamp(item.eventAt, "duplicate event"),
      evidenceAvailableAt: assertTimestamp(item.evidenceAvailableAt, "duplicate evidence"),
    }
  })
  unique(rows.map((row) => row.relationshipId), "duplicates")
  return rows
}

function parseStatuses(value: unknown): StatusRow[] {
  if (!isObject(value) || !Array.isArray(value.updates)) throw new FixtureError("status malformed")
  assertOnly(value, ["updates"], "status file")
  const rows = value.updates.map((item) => {
    if (!isObject(item)) throw new FixtureError("status row malformed")
    assertOnly(item, ["updateId", "targetType", "targetId", "eventAt", "evidenceAvailableAt", "statement", "deliveryDate", "authorRole"], "status")
    return {
      updateId: assertString(item.updateId, "updateId"),
      targetType: enumValue(item.targetType, ["case", "jira", "action"], "status target"),
      targetId: assertString(item.targetId, "status target id"),
      eventAt: assertTimestamp(item.eventAt, "status event"),
      evidenceAvailableAt: assertTimestamp(item.evidenceAvailableAt, "status evidence"),
      statement: assertString(item.statement, "statement"),
      deliveryDate: envelope(item.deliveryDate, "status delivery"),
      authorRole: role(item.authorRole, "status role"),
    }
  })
  unique(rows.map((row) => row.updateId), "statuses")
  return rows
}

function parseContributions(value: unknown): ContributionRow[] {
  if (!isObject(value) || !Array.isArray(value.contributions)) throw new FixtureError("contributions malformed")
  assertOnly(value, ["fictional", "contributions"], "contributions file")
  if (value.fictional !== true) throw new FixtureError("contributions are not fictional")
  const rows = value.contributions.map((item) => {
    if (!isObject(item)) throw new FixtureError("contribution malformed")
    assertOnly(item, ["contributionId", "eventAt", "evidenceAvailableAt", "actorRole", "role", "action", "decision", "outcome", "sourceId"], "contribution")
    return {
      contributionId: assertString(item.contributionId, "contributionId"),
      eventAt: assertTimestamp(item.eventAt, "contribution event"),
      evidenceAvailableAt: assertTimestamp(item.evidenceAvailableAt, "contribution evidence"),
      actorRole: role(item.actorRole, "contribution role"),
      role: assertString(item.role, "contribution duty"),
      action: assertString(item.action, "contribution action"),
      decision: envelope(item.decision, "contribution decision"),
      outcome: envelope(item.outcome, "contribution outcome"),
      sourceId: assertString(item.sourceId, "contribution source"),
    }
  })
  unique(rows.map((row) => row.contributionId), "contributions")
  return rows
}

function parseHistory(value: unknown): HistoryRow[] {
  if (!isObject(value) || !Array.isArray(value.records)) throw new FixtureError("history malformed")
  assertOnly(value, ["records"], "history file")
  const rows = value.records.map((item) => {
    if (!isObject(item)) throw new FixtureError("history row malformed")
    assertOnly(item, ["historyId", "kind", "formalApprovalAt", "eventAt", "evidenceAvailableAt", "theme", "citation", "coverageNote"], "history")
    const coverage = typeof item.coverageNote === "string" ? enumValue(item.coverageNote, ["cited"], "coverage note") : envelope(item.coverageNote, "coverage note")
    return {
      historyId: assertString(item.historyId, "historyId"),
      kind: enumValue(item.kind, ["formal", "preliminary", "rejected", "reopening"], "kind"),
      formalApprovalAt: envelope(item.formalApprovalAt, "formalApprovalAt"),
      eventAt: assertTimestamp(item.eventAt, "history event"),
      evidenceAvailableAt: assertTimestamp(item.evidenceAvailableAt, "history evidence"),
      theme: assertString(item.theme, "theme"),
      citation: assertString(item.citation, "citation"),
      coverageNote: coverage,
    }
  })
  unique(rows.map((row) => row.historyId), "history")
  return rows
}
