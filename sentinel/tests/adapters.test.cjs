const assert = require("assert")
const crypto = require("crypto")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { spawn } = require("child_process")
const { test } = require("node:test")
const { run } = require("../dist/engine.js")
const {
  datasetDirectory,
  readAdapterLog,
  resetAdapterLog,
  retrieveCases,
  retrieveConversation,
  retrieveIdentity,
  retrieveIssues,
  retrieveRelated,
  sealAppliedIdentity,
} = require("../dist/adapters.js")
const {
  WORKSPACE_SCHEMA,
  WORKSPACE_SCHEMA_P1,
  WORKSPACE_SCHEMA_P2,
  appendLaterEvidence,
  attachProfile,
  configureSources,
  createWorkspace,
  evidenceVisibleAt,
  previewActivities,
  readScopedEvidence,
  recomputeAssessment,
  resumeWorkspace,
  submitAct,
} = require("../dist/workspace.js")

const root = path.join(__dirname, "..")
const ecpd = path.join(root, "fixtures", "ecpd-full")

function req() {
  return "req-" + crypto.randomBytes(8).toString("hex")
}

function context(accountId) {
  const workspaceId = "ws-aaaaaaaaaaaaaaaa"
  const base = { workspaceId, agencyId: "ecpd", accountId }
  if (!accountId) return base
  return { ...base, grant: sealAppliedIdentity(workspaceId, accountId) }
}

function open(agencyId) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p3-"))
  const created = createWorkspace(dir, agencyId)
  assert.equal(created.ok, true, (created.errors || []).join(";"))
  return { dir, id: created.workspaceId, revision: created.revision }
}

function useDataset(ctx, datasetId) {
  resetAdapterLog()
  const configured = configureSources(ctx.dir, ctx.id, datasetId, ctx.revision, req())
  assert.equal(configured.ok, true, (configured.errors || []).join(";"))
  ctx.revision = configured.revision
  return configured
}

function view(ctx) {
  const seen = previewActivities(ctx.dir, ctx.id)
  assert.equal(seen.ok, true, (seen.errors || []).join(";"))
  ctx.revision = seen.revision
  return seen
}

function submit(ctx, action, patch) {
  const seen = view(ctx)
  const activity = seen.activities.filter((item) => item.action === action && item.available && item.targets.length)[0]
  assert.ok(activity, action)
  const target = activity.targets[0]
  const body = {
    expectedRevision: seen.revision,
    requestId: req(),
    action,
    actorRole: activity.roles[0],
    evidenceIds: target.evidenceIds.slice(),
    targetType: target.targetType,
    targetId: target.id ? target.id : null,
  }
  if (action === "satisfaction_review") body.satisfactionOutcome = "conditional_acceptance"
  if (patch) Object.assign(body, patch)
  const result = submitAct(ctx.dir, ctx.id, body)
  if (result.revision) ctx.revision = result.revision
  return result
}

function submitEvery(ctx, action) {
  for (;;) {
    const seen = view(ctx)
    if (!seen.activities.some((item) => item.action === action && item.available && item.targets.length)) return
    const result = submit(ctx, action)
    assert.equal(result.outcome, "applied", result.refusalReason || (result.errors || []).join(";"))
  }
}

function stateOf(result) {
  return JSON.parse(fs.readFileSync(path.join(result.outDir, "state.json"), "utf8"))
}

test("P3 adapters read Slack, Salesforce identity, cases, and Jira independently", () => {
  resetAdapterLog()
  const conversation = retrieveConversation(ecpd, context())
  assert.equal(conversation.source, "slack")
  assert.equal(conversation.operation, "conversation")
  assert.equal(conversation.coverage, "complete")
  assert.ok(conversation.recordIds.indexOf("conv-ecpd") !== -1)
  assert.ok(conversation.provenance.indexOf("conversation.json") !== -1)
  assert.equal(readAdapterLog().some((entry) => entry.file === "cases.json" || entry.file === "jira.json"), false)
  const identity = retrieveIdentity(ecpd, context())
  assert.equal(identity.source, "salesforce")
  assert.equal(identity.operation, "identity_lookup")
  assert.ok(identity.recordIds.indexOf("cand-ecpd") !== -1)
  const beforeCases = readAdapterLog().length
  const blocked = retrieveCases(ecpd, { workspaceId: "ws-aaaaaaaaaaaaaaaa", agencyId: "ecpd" })
  assert.equal(blocked.coverage, "failed")
  assert.equal(readAdapterLog().length, beforeCases)
  const cases = retrieveCases(ecpd, context("ACCT-ECPD-FICTION"))
  assert.equal(cases.operation, "cases")
  assert.ok(cases.recordIds.indexOf("SF-ECPD-01") !== -1)
  assert.equal(JSON.stringify(cases).indexOf("SF-OTHER-1"), -1)
  assert.equal(JSON.stringify(cases).indexOf("OTHER-AGENCY"), -1)
  assert.ok(cases.excludedCount > 0)
  const issues = retrieveIssues(ecpd, context("ACCT-ECPD-FICTION"))
  assert.equal(issues.source, "jira")
  assert.equal(issues.operation, "issues")
  assert.ok(issues.recordIds.indexOf("JIRA-ECPD-441") !== -1)
  assert.equal(issues.provenance.indexOf("jira.json") !== -1, true)
  const related = retrieveRelated(ecpd, context("ACCT-ECPD-FICTION"), ["msg-ecpd-1"].concat(cases.recordIds, issues.recordIds))
  const duplicates = related.records["duplicates.json"]
  assert.notEqual(JSON.stringify(duplicates).indexOf("dup-explicit-08"), -1)
  assert.equal(JSON.stringify(related).indexOf("SF-OTHER-1"), -1)
})

test("P3 coverage distinguishes missing, empty, partial, failed, and unknown", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-coverage-"))
  const missing = retrieveIssues(dir, context("ACCT-ECPD-FICTION"))
  assert.equal(missing.coverage, "unavailable")
  assert.notEqual(missing.coverage, "empty")
  fs.writeFileSync(path.join(dir, "jira.json"), JSON.stringify({ retrievalScope: "complete", issues: [] }))
  const empty = retrieveIssues(dir, context("ACCT-ECPD-FICTION"))
  assert.equal(empty.coverage, "empty")
  fs.writeFileSync(path.join(dir, "cases.json"), JSON.stringify({
    retrievalScope: "complete",
    cases: [{ caseId: "SF-KEPT-1", accountId: "ACCT-ECPD-FICTION", evidenceAvailableAt: "2026-11-02T11:10:00-05:00" }],
  }))
  const partial = retrieveRelated(dir, context("ACCT-ECPD-FICTION"), ["SF-KEPT-1"])
  assert.equal(partial.coverage, "partial")
  assert.ok(partial.missing.indexOf("status.json") !== -1)
  fs.writeFileSync(path.join(dir, "cases.json"), "{")
  const malformed = retrieveCases(dir, context("ACCT-ECPD-FICTION"))
  assert.equal(malformed.coverage, "failed")
  assert.equal(malformed.records["cases.json"], undefined)
  fs.writeFileSync(path.join(dir, "jira.json"), JSON.stringify({
    retrievalScope: "unknown",
    issues: [{ issueId: "JIRA-KEPT-1", accountId: "ACCT-ECPD-FICTION", deliveryDate: { state: "null" }, resolutionEvidence: "none" }],
  }))
  const unknown = retrieveIssues(dir, context("ACCT-ECPD-FICTION"))
  assert.equal(unknown.coverage, "unknown")
  assert.deepEqual(unknown.records["jira.json"].issues[0].deliveryDate, { state: "null" })
  assert.equal(unknown.records["jira.json"].issues[0].resolutionEvidence, "none")
})

test("P3 dataset selection does not retrieve cases or confirm identity", () => {
  const ctx = open("ecpd")
  useDataset(ctx, "ecpd-full")
  const calls = readAdapterLog()
  assert.equal(calls.some((entry) => entry.file === "cases.json" || entry.file === "jira.json"), false)
  const seen = view(ctx)
  assert.equal(seen.sources.filter((item) => item.source === "slack")[0].status, "retrieved")
  const salesforce = seen.sources.filter((item) => item.source === "salesforce")[0]
  const jira = seen.sources.filter((item) => item.source === "jira")[0]
  assert.equal(salesforce.status, "not_retrieved")
  assert.match(salesforce.availability, /has not occurred/)
  assert.equal(salesforce.recordCount, null)
  assert.equal(jira.status, "not_retrieved")
  assert.equal(JSON.stringify(seen.sources).indexOf("SF-"), -1)
  assert.equal(JSON.stringify(seen.sources).indexOf("JIRA-"), -1)
  const activated = submit(ctx, "manual_activation")
  assert.equal(activated.outcome, "applied")
  const handoff = fs.readFileSync(path.join(activated.outDir, "urgent-handoff.md"), "utf8")
  assert.match(handoff, /uses only conversation/)
  assert.match(handoff, /Salesforce cases were not read/)
  assert.equal(readAdapterLog().some((entry) => entry.operation === "cases" || entry.operation === "issues"), false)
})

test("P3 ambiguous identity does not open scoped retrieval", () => {
  const ctx = open("ecpd")
  useDataset(ctx, "ambiguous")
  const activated = submit(ctx, "manual_activation")
  assert.equal(activated.outcome, "applied")
  resetAdapterLog()
  const seen = view(ctx)
  const identity = seen.activities.filter((item) => item.action === "identity_confirmation")[0]
  const refused = submitAct(ctx.dir, ctx.id, {
    expectedRevision: seen.revision,
    requestId: req(),
    action: "identity_confirmation",
    actorRole: identity.roles[0],
    evidenceIds: ["cand-a"],
    targetType: "identity",
    targetId: "cand-a",
  })
  assert.equal(refused.outcome, "refused")
  assert.equal(stateOf(refused).stoppingPoint, "blocked_identity")
  assert.equal(readAdapterLog().some((entry) => entry.file === "cases.json" || entry.file === "jira.json"), false)
})

test("P3 confirmed identity retrieves scoped records and preserves an earlier report", () => {
  const ctx = open("ecpd")
  useDataset(ctx, "ecpd-full")
  assert.equal(submit(ctx, "manual_activation").outcome, "applied")
  const before = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
  const firstReport = before.events.filter((event) => event.kind === "report_snapshot").pop()
  resetAdapterLog()
  const confirmed = submit(ctx, "identity_confirmation")
  assert.equal(confirmed.outcome, "applied", confirmed.refusalReason)
  assert.equal(stateOf(confirmed).stoppingPoint, "qualification_drafted")
  const calls = readAdapterLog()
  assert.equal(calls.some((entry) => entry.operation === "cases"), true)
  assert.equal(calls.some((entry) => entry.operation === "issues"), true)
  const after = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
  const kept = after.events.filter((event) => event.eventId === firstReport.eventId)[0]
  assert.deepEqual(kept.files, firstReport.files)
  const snapshots = after.events.filter((event) => event.kind === "source_snapshot")
  const dataset = snapshots.filter((event) => (event.retrievals || []).some((item) => item.operation === "conversation"))[0]
  const scoped = snapshots.filter((event) => (event.retrievals || []).some((item) => item.operation === "cases")).pop()
  assert.equal(dataset.files["cases.json"], undefined)
  assert.equal(dataset.files["jira.json"], undefined)
  assert.ok(scoped.files["cases.json"])
  assert.ok(scoped.files["jira.json"])
  assert.equal(JSON.stringify(snapshots[snapshots.length - 1].retrievals).indexOf("SF-OTHER-1"), -1)
  const later = appendLaterEvidence(ctx.dir, ctx.id, after.revision, req())
  assert.equal(later.ok, true, (later.errors || []).join(";"))
  const resumed = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
  assert.deepEqual(resumed.events.filter((event) => event.eventId === firstReport.eventId)[0].files, firstReport.files)
  assert.notEqual(JSON.stringify(resumed.events).indexOf("status-later-fictional"), -1)
  const again = resumeWorkspace(ctx.dir, ctx.id, path.join(ctx.dir, "resume"), "resume-p3")
  assert.equal(again.ok, true, (again.errors || []).join(";"))
  assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8")).events.some((event) => JSON.stringify(event).indexOf("status-later-fictional") !== -1), true)
})

test("P3 restoration datasets keep the accepted outcomes", () => {
  function finish(datasetId, expectClosure) {
    const ctx = open("ecpd")
    useDataset(ctx, datasetId)
    ;["manual_activation", "identity_confirmation", "urgent_handoff_acceptance", "formal_escalation_approval"].forEach((action) => {
      const result = submit(ctx, action)
      assert.equal(result.outcome, "applied", datasetId + " " + action + " " + result.refusalReason)
    })
    submitEvery(ctx, "lead_acceptance")
    submitEvery(ctx, "support_acceptance")
    submitEvery(ctx, "ownership_acceptance")
    ;["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].forEach((action) => {
      assert.equal(submit(ctx, action).outcome, "applied")
    })
    const closed = submit(ctx, "closure")
    if (expectClosure) {
      assert.equal(closed.outcome, "applied", closed.refusalReason)
      const standing = submit(ctx, "standing_determination")
      assert.equal(standing.outcome, "applied", standing.refusalReason)
      assert.equal(stateOf(standing).stoppingPoint, "standing_recorded_simulated")
      return
    }
    assert.equal(closed.outcome, "refused")
    assert.equal(stateOf(closed).stoppingPoint, "closure_blocked_simulated")
    assert.notEqual(stateOf(closed).operationalAssessment, "supported")
  }
  finish("ecpd-full", true)
  finish("ecpd", false)
  finish("ecpd-restored", false)
})

test("P3 a missing Jira file stays unavailable after identity", () => {
  const ctx = open("npfa")
  useDataset(ctx, "npfa")
  assert.equal(submit(ctx, "manual_activation").outcome, "applied")
  const confirmed = submit(ctx, "identity_confirmation")
  assert.equal(confirmed.outcome, "applied", confirmed.refusalReason)
  const seen = view(ctx)
  const jira = seen.sources.filter((item) => item.source === "jira")[0]
  const salesforce = seen.sources.filter((item) => item.source === "salesforce")[0]
  assert.equal(jira.coverage, "unavailable")
  assert.equal(jira.recordCount, null)
  assert.notEqual(jira.coverage, "empty")
  assert.equal(salesforce.status, "retrieved")
  assert.notEqual(salesforce.coverage, "unavailable")
})

test("P3 security, migration, and CLI parity", () => {
  assert.throws(() => datasetDirectory("../secrets"), /escapes|not allowed/)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-link-"))
  fs.writeFileSync(path.join(dir, "jira.json"), JSON.stringify({ retrievalScope: "complete", issues: [] }))
  const outside = path.join(dir, "outside.json")
  fs.writeFileSync(outside, "{\"issues\":[{\"issueId\":\"LEAKED\"}]}")
  fs.unlinkSync(path.join(dir, "jira.json"))
  fs.symlinkSync(outside, path.join(dir, "jira.json"))
  const linked = retrieveIssues(dir, context("ACCT-ECPD-FICTION"))
  assert.equal(linked.coverage, "failed")
  assert.equal(JSON.stringify(linked.records).indexOf("LEAKED"), -1)
  const stamp = fs.statSync(path.join(ecpd, "cases.json")).mtimeMs
  retrieveCases(ecpd, context("ACCT-ECPD-FICTION"))
  assert.equal(fs.statSync(path.join(ecpd, "cases.json")).mtimeMs, stamp)
  const ctx = open("ecpd")
  const file = path.join(ctx.dir, ctx.id, "workspace.json")
  const original = JSON.parse(fs.readFileSync(file, "utf8"))
  original.schema = WORKSPACE_SCHEMA_P2
  fs.writeFileSync(file, JSON.stringify(original, null, 2) + "\n")
  const resumed = resumeWorkspace(ctx.dir, ctx.id, path.join(ctx.dir, "out"), "migrate-p2")
  assert.equal(resumed.ok, true, (resumed.errors || []).join(";"))
  const preserved = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.p2.json"), "utf8"))
  assert.equal(preserved.schema, WORKSPACE_SCHEMA_P2)
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).schema, WORKSPACE_SCHEMA)
  assert.notEqual(WORKSPACE_SCHEMA, WORKSPACE_SCHEMA_P1)
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p3-shared-"))
  const other = createWorkspace(shared, "ecpd")
  const otherConfigured = configureSources(shared, other.workspaceId, "ecpd", other.revision, req())
  assert.equal(otherConfigured.ok, true, (otherConfigured.errors || []).join(";"))
  const foreign = "evidence-only-in-adapter-workspace"
  const otherFile = path.join(shared, other.workspaceId, "workspace.json")
  const parsed = JSON.parse(fs.readFileSync(otherFile, "utf8"))
  const otherSnapshot = parsed.events.filter((event) => event.kind === "source_snapshot").pop()
  otherSnapshot.files["conversation.json"].note = foreign
  fs.writeFileSync(otherFile, JSON.stringify(parsed))
  const created = createWorkspace(shared, "ecpd")
  const primary = { dir: shared, id: created.workspaceId, revision: created.revision }
  useDataset(primary, "ecpd-full")
  const leaked = submitAct(primary.dir, primary.id, {
    expectedRevision: primary.revision,
    requestId: req(),
    action: "manual_activation",
    actorRole: "initiating_stakeholder",
    evidenceIds: [foreign],
    targetType: "conversation",
    targetId: "conv-ecpd",
  })
  assert.match(leaked.errors.join(" "), /outside this workspace/)
  const cli = open("ecpd")
  useDataset(cli, "ecpd-full")
  const library = open("ecpd")
  useDataset(library, "ecpd-full")
  const libResult = submit(library, "manual_activation")
  const seen = view(cli)
  const target = seen.activities.filter((item) => item.action === "manual_activation")[0].targets[0]
  const child = spawn(process.execPath, [
    path.join(root, "dist", "cli.js"),
    "--out", path.join(cli.dir, "cli-out"),
    "--workspace-root", cli.dir,
    "--workspace", cli.id,
    "--act-action", "manual_activation",
    "--act-role", "initiating_stakeholder",
    "--act-evidence", target.evidenceIds.join(","),
    "--act-target-type", target.targetType,
    "--act-target", target.id,
    "--act-request", req(),
    "--act-revision", seen.revision,
  ], { cwd: root })
  let text = ""
  child.stdout.on("data", (chunk) => { text += chunk })
  child.stderr.on("data", (chunk) => { text += chunk })
  return new Promise((resolve, reject) => {
    child.on("exit", (code) => {
      try {
        assert.equal(code, 0, text)
        assert.equal(JSON.parse(text).stoppingPoint, stateOf(libResult).stoppingPoint)
        resolve()
      } catch (error) {
        reject(error)
      }
    })
  })
})

function comparable(state, coverage) {
  return {
    stoppingPoint: state.stoppingPoint,
    operationalAssessment: state.operationalAssessment,
    closure: state.closure,
    lifecycle: state.lifecycle,
    concerns: state.concerns,
    responsibilities: state.responsibilities,
    coverage: (coverage || []).map((item) => ({ source: item.source, status: item.status, coverage: item.coverage, recordCount: item.recordCount })),
  }
}

function advanceToClosure(datasetId) {
  const ctx = open("ecpd")
  useDataset(ctx, datasetId)
  ;["manual_activation", "identity_confirmation", "urgent_handoff_acceptance", "formal_escalation_approval"].forEach((action) => {
    assert.equal(submit(ctx, action).outcome, "applied", action)
  })
  submitEvery(ctx, "lead_acceptance")
  submitEvery(ctx, "support_acceptance")
  submitEvery(ctx, "ownership_acceptance")
  ;["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].forEach((action) => {
    assert.equal(submit(ctx, action).outcome, "applied", action)
  })
  return ctx
}

test("P3-R01 legacy profile attachment does not persist cases or issues", () => {
  const ctx = open("ecpd")
  resetAdapterLog()
  const attached = attachProfile(ctx.dir, ctx.id, "ecpd-full", ctx.revision, req())
  assert.equal(attached.ok, true, (attached.errors || []).join(";"))
  const journal = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
  const snapshot = journal.events.filter((event) => event.kind === "source_snapshot").pop()
  assert.equal(snapshot.files["cases.json"], undefined)
  assert.equal(snapshot.files["jira.json"], undefined)
  assert.equal(JSON.stringify(snapshot).indexOf("SF-"), -1)
  assert.equal(JSON.stringify(snapshot).indexOf("JIRA-"), -1)
  assert.equal(readAdapterLog().some((entry) => entry.file === "cases.json" || entry.file === "jira.json"), false)
  const seen = view({ ...ctx, revision: attached.revision })
  assert.equal(seen.sources.filter((item) => item.source === "salesforce")[0].status, "not_retrieved")
  assert.equal(seen.sources.filter((item) => item.source === "jira")[0].status, "not_retrieved")
})

test("P3-R02 an account id does not authorize scoped retrieval", () => {
  resetAdapterLog()
  const forged = { workspaceId: "ws-aaaaaaaaaaaaaaaa", agencyId: "ecpd", accountId: "ACCT-ECPD-FICTION", grant: { workspaceId: "ws-aaaaaaaaaaaaaaaa", accountId: "ACCT-ECPD-FICTION" } }
  const direct = retrieveCases(ecpd, forged)
  assert.equal(direct.coverage, "failed")
  assert.equal(readAdapterLog().some((entry) => entry.file === "cases.json" || entry.file === "jira.json"), false)
  const early = open("ecpd")
  useDataset(early, "ecpd-full")
  resetAdapterLog()
  const denied = readScopedEvidence(early.dir, early.id, "ACCT-ECPD-FICTION")
  assert.equal(denied.ok, false)
  assert.equal(readAdapterLog().some((entry) => entry.operation === "cases" || entry.operation === "issues"), false)
  assert.equal(submit(early, "manual_activation").outcome, "applied")
  assert.equal(submit(early, "identity_confirmation").outcome, "applied")
  resetAdapterLog()
  const mismatched = readScopedEvidence(early.dir, early.id, "ACCT-NPFA-FICTION")
  assert.equal(mismatched.ok, false)
  assert.equal(mismatched.recordIds.length, 0)
  assert.equal(readAdapterLog().some((entry) => entry.operation === "cases" || entry.operation === "issues"), false)
  const allowed = readScopedEvidence(early.dir, early.id)
  assert.equal(allowed.ok, true, allowed.errors.join(";"))
  assert.ok(allowed.recordIds.indexOf("SF-ECPD-01") !== -1)
  assert.equal(allowed.recordIds.indexOf("SF-OTHER-1"), -1)
  const other = open("npfa")
  useDataset(other, "npfa")
  assert.equal(submit(other, "manual_activation").outcome, "applied")
  assert.equal(submit(other, "identity_confirmation").outcome, "applied")
  resetAdapterLog()
  const crossed = readScopedEvidence(other.dir, other.id, "ACCT-ECPD-FICTION")
  assert.equal(crossed.ok, false)
  assert.equal(readAdapterLog().some((entry) => entry.file === "cases.json"), false)
})

test("P3-R03 recomputed assessment excludes later evidence", () => {
  const ctx = open("ecpd")
  useDataset(ctx, "ecpd-full")
  assert.equal(submit(ctx, "manual_activation").outcome, "applied")
  assert.equal(submit(ctx, "identity_confirmation").outcome, "applied")
  const beforeJournal = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
  const beforeReport = beforeJournal.events.filter((event) => event.kind === "report_snapshot").pop()
  const beforeSnapshot = beforeJournal.events.filter((event) => event.kind === "source_snapshot").pop()
  const beforeTimes = beforeSnapshot.files["status.json"].updates.map((row) => [row.updateId, row.evidenceAvailableAt])
  const beforeAssessment = recomputeAssessment(ctx.dir, ctx.id)
  assert.equal(beforeAssessment.ok, true, beforeAssessment.errors.join(";"))
  const appended = appendLaterEvidence(ctx.dir, ctx.id, beforeJournal.revision, req())
  assert.equal(appended.ok, true, (appended.errors || []).join(";"))
  const afterJournal = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
  const keptReport = afterJournal.events.filter((event) => event.eventId === beforeReport.eventId)[0]
  assert.deepEqual(keptReport.files, beforeReport.files)
  assert.deepEqual(afterJournal.events.filter((event) => event.kind === "decision_recorded"), beforeJournal.events.filter((event) => event.kind === "decision_recorded"))
  const afterSnapshot = afterJournal.events.filter((event) => event.kind === "source_snapshot").pop()
  const afterTimes = afterSnapshot.files["status.json"].updates.filter((row) => row.updateId !== "status-later-fictional").map((row) => [row.updateId, row.evidenceAvailableAt])
  assert.deepEqual(afterTimes, beforeTimes)
  const cutoff = afterSnapshot.files["clock.json"].initialAssessmentAsOf
  const visible = evidenceVisibleAt(afterSnapshot.files, cutoff)
  assert.equal(visible.indexOf("status-later-fictional"), -1)
  assert.ok(evidenceVisibleAt(afterSnapshot.files, "2026-11-26T12:00:00-05:00").indexOf("status-later-fictional") !== -1)
  const recomputed = recomputeAssessment(ctx.dir, ctx.id)
  assert.equal(recomputed.ok, true, recomputed.errors.join(";"))
  assert.equal(recomputed.assessment, beforeAssessment.assessment)
  assert.equal(recomputed.assessment.indexOf("status-later-fictional"), -1)
  assert.deepEqual(recomputed.concerns, beforeAssessment.concerns)
  assert.deepEqual(recomputed.closure, beforeAssessment.closure)
  assert.deepEqual(recomputed.operationalAssessment, beforeAssessment.operationalAssessment)
})

test("P3-R03 later evidence does not apply a refused decision", () => {
  const ctx = open("ecpd")
  useDataset(ctx, "ecpd-full")
  assert.equal(submit(ctx, "manual_activation").outcome, "applied")
  const seen = view(ctx)
  const identity = seen.activities.filter((item) => item.action === "identity_confirmation")[0]
  const refused = submitAct(ctx.dir, ctx.id, {
    expectedRevision: seen.revision,
    requestId: req(),
    action: "identity_confirmation",
    actorRole: identity.roles[0],
    evidenceIds: ["lookup-cand-ecpd"],
    targetType: "identity",
    targetId: "lookup-cand-ecpd",
  })
  assert.equal(refused.outcome, "refused")
  ctx.revision = refused.revision
  assert.equal(submit(ctx, "identity_confirmation").outcome, "applied")
  const blocked = advanceToClosure("ecpd")
  const closure = submit(blocked, "closure")
  assert.equal(closure.outcome, "refused")
  const blockedJournal = JSON.parse(fs.readFileSync(path.join(blocked.dir, blocked.id, "workspace.json"), "utf8"))
  const refusedClosure = blockedJournal.events.filter((event) => event.action === "closure")[0]
  const before = recomputeAssessment(blocked.dir, blocked.id)
  const appended = appendLaterEvidence(blocked.dir, blocked.id, blockedJournal.revision, req())
  assert.equal(appended.ok, true, (appended.errors || []).join(";"))
  const afterJournal = JSON.parse(fs.readFileSync(path.join(blocked.dir, blocked.id, "workspace.json"), "utf8"))
  assert.deepEqual(afterJournal.events.filter((event) => event.eventId === refusedClosure.eventId)[0], refusedClosure)
  const after = recomputeAssessment(blocked.dir, blocked.id)
  assert.deepEqual(after.closure, before.closure)
  assert.notEqual(after.lifecycle.closure, "completed")
  const identityJournal = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
  const refusedIdentity = identityJournal.events.filter((event) => event.action === "identity_confirmation" && event.outcome === "refused")[0]
  const added = appendLaterEvidence(ctx.dir, ctx.id, identityJournal.revision, req())
  assert.equal(added.ok, true, (added.errors || []).join(";"))
  const identityAfter = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
  assert.deepEqual(identityAfter.events.filter((event) => event.eventId === refusedIdentity.eventId)[0], refusedIdentity)
})

test("P3-R04 browser and CLI agree on the same revision", async () => {
  const ctx = open("ecpd")
  useDataset(ctx, "ecpd-full")
  assert.equal(submit(ctx, "manual_activation").outcome, "applied")
  assert.equal(submit(ctx, "identity_confirmation").outcome, "applied")
  const seen = view(ctx)
  const library = comparable(seen.state, seen.sources)
  const revision = seen.revision
  const child = spawn(process.execPath, [
    path.join(root, "dist", "cli.js"),
    "--out", path.join(ctx.dir, "inspect-out"),
    "--workspace-root", ctx.dir,
    "--workspace", ctx.id,
    "--inspect",
  ], { cwd: root })
  let text = ""
  child.stdout.on("data", (chunk) => { text += chunk })
  child.stderr.on("data", (chunk) => { text += chunk })
  await new Promise((resolve, reject) => {
    child.on("exit", (code) => {
      if (code !== 0) reject(new Error(text))
      else resolve()
    })
  })
  const inspected = JSON.parse(text)
  assert.deepEqual(comparable(inspected, inspected.coverage), library)
  assert.equal(inspected.revision, revision)
  const port = 4733
  const server = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: String(port), SENTINEL_WORKSPACES: ctx.dir },
  })
  await new Promise((resolve) => server.stdout.once("data", resolve))
  const body = await new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: "/api/activities?workspaceId=" + ctx.id, method: "GET" }, (response) => {
      const chunks = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))))
    })
    request.on("error", reject)
    request.end()
  })
  server.kill()
  assert.deepEqual(comparable(body.state, body.sources), library)
  assert.equal(body.revision, revision)
  assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8")).revision, revision)
})

test("P3-R05 later evidence endpoint keeps its guards", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-evidence-"))
  const port = 4734
  const server = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: String(port), SENTINEL_WORKSPACES: dir },
  })
  await new Promise((resolve) => server.stdout.once("data", resolve))
  const origin = "http://127.0.0.1:" + port
  function call(method, pathname, body, headers) {
    const payload = body ? JSON.stringify(body) : ""
    return new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1",
        port,
        path: pathname,
        method,
        headers: { Origin: origin, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), ...(headers || {}) },
      }, (response) => {
        const chunks = []
        response.on("data", (chunk) => chunks.push(chunk))
        response.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8")
          let parsed = {}
          try { parsed = raw ? JSON.parse(raw) : {} } catch (error) { parsed = { raw } }
          resolve({ status: response.statusCode, body: parsed })
        })
      })
      request.on("error", reject)
      if (payload) request.write(payload)
      request.end()
    })
  }
  try {
    const token = (await call("GET", "/api/workspaces")).body.csrfToken
    const created = await call("POST", "/api/workspaces", { agencyId: "ecpd" }, { "X-Sentinel-CSRF": token })
    const id = created.body.workspaceId
    const other = await call("POST", "/api/workspaces", { agencyId: "npfa" }, { "X-Sentinel-CSRF": token })
    const configured = await call("POST", "/api/sources", {
      workspaceId: id, expectedRevision: created.body.revision, datasetId: "ecpd-full", requestId: req(),
    }, { "X-Sentinel-CSRF": token })
    assert.equal(configured.status, 200, JSON.stringify(configured.body))
    const early = await call("POST", "/api/evidence", {
      workspaceId: id, expectedRevision: configured.body.revision, requestId: req(),
    }, { "X-Sentinel-CSRF": token })
    assert.equal(early.status, 422)
    assert.match(early.body.errors.join(" "), /identity/)
    const badHost = await call("POST", "/api/evidence", { workspaceId: id, expectedRevision: configured.body.revision, requestId: req() }, { Host: "evil.example", "X-Sentinel-CSRF": token })
    assert.equal(badHost.status, 403)
    const badOrigin = await call("POST", "/api/evidence", { workspaceId: id, expectedRevision: configured.body.revision, requestId: req() }, { Origin: "http://127.0.0.1:1", "X-Sentinel-CSRF": token })
    assert.equal(badOrigin.status, 403)
    const missingHeaders = { Origin: origin, "Content-Type": "application/json" }
    const missingPayload = JSON.stringify({ workspaceId: id, expectedRevision: configured.body.revision, requestId: req() })
    const missingToken = await new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1", port, path: "/api/evidence", method: "POST",
        headers: { ...missingHeaders, "Content-Length": Buffer.byteLength(missingPayload) },
      }, (response) => {
        const chunks = []
        response.on("data", (chunk) => chunks.push(chunk))
        response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }))
      })
      request.on("error", reject)
      request.write(missingPayload)
      request.end()
    })
    assert.equal(missingToken.status, 403)
    const extra = await call("POST", "/api/evidence", { workspaceId: id, expectedRevision: configured.body.revision, requestId: req(), accountId: "ACCT-ECPD-FICTION" }, { "X-Sentinel-CSRF": token })
    assert.equal(extra.status, 400)
    const oversized = await call("POST", "/api/evidence", { workspaceId: id, expectedRevision: configured.body.revision, requestId: req(), padding: "x".repeat(3000) }, { "X-Sentinel-CSRF": token })
    assert.equal(oversized.status, 413)
    const activities = await call("GET", "/api/activities?workspaceId=" + id)
    const activation = activities.body.activities.filter((item) => item.action === "manual_activation")[0]
    const activated = await call("POST", "/api/acts", {
      workspaceId: id, expectedRevision: activities.body.revision, requestId: req(), action: "manual_activation",
      actorRole: activation.roles[0], evidenceIds: activation.targets[0].evidenceIds, targetType: activation.targets[0].targetType, targetId: activation.targets[0].id,
    }, { "X-Sentinel-CSRF": token })
    assert.equal(activated.status, 200, JSON.stringify(activated.body))
    const next = await call("GET", "/api/activities?workspaceId=" + id)
    const identity = next.body.activities.filter((item) => item.action === "identity_confirmation")[0]
    const wrong = await call("POST", "/api/acts", {
      workspaceId: id, expectedRevision: next.body.revision, requestId: req(), action: "identity_confirmation",
      actorRole: identity.roles[0], evidenceIds: ["lookup-cand-ecpd"], targetType: "identity", targetId: "lookup-cand-ecpd",
    }, { "X-Sentinel-CSRF": token })
    assert.equal(wrong.body.outcome, "refused")
    const confirmedView = await call("GET", "/api/activities?workspaceId=" + id)
    const confirm = confirmedView.body.activities.filter((item) => item.action === "identity_confirmation")[0]
    const confirmed = await call("POST", "/api/acts", {
      workspaceId: id, expectedRevision: confirmedView.body.revision, requestId: req(), action: "identity_confirmation",
      actorRole: confirm.roles[0], evidenceIds: confirm.targets[0].evidenceIds, targetType: confirm.targets[0].targetType, targetId: confirm.targets[0].id,
    }, { "X-Sentinel-CSRF": token })
    assert.equal(confirmed.body.outcome, "applied")
    const requestId = req()
    const added = await call("POST", "/api/evidence", {
      workspaceId: id, expectedRevision: confirmed.body.revision, requestId,
    }, { "X-Sentinel-CSRF": token })
    assert.equal(added.status, 200, JSON.stringify(added.body))
    const again = await call("POST", "/api/evidence", {
      workspaceId: id, expectedRevision: "rev-1", requestId,
    }, { "X-Sentinel-CSRF": token })
    assert.equal(again.status, 200)
    assert.equal(again.body.idempotent, true)
    const conflict = await call("POST", "/api/evidence", {
      workspaceId: id, expectedRevision: "rev-1", requestId: req(),
    }, { "X-Sentinel-CSRF": token })
    assert.equal(conflict.status, 409)
    const isolated = await call("POST", "/api/evidence", {
      workspaceId: other.body.workspaceId, expectedRevision: other.body.revision, requestId: req(),
    }, { "X-Sentinel-CSRF": token })
    assert.equal(isolated.status, 422)
    const stored = JSON.parse(fs.readFileSync(path.join(dir, id, "workspace.json"), "utf8"))
    const refused = stored.events.filter((event) => event.action === "identity_confirmation" && event.outcome === "refused")[0]
    assert.equal(refused.replay, false)
    assert.equal(JSON.stringify(stored.events.filter((event) => event.kind === "source_snapshot").pop()).indexOf("status-later-fictional") !== -1, true)
    const otherFile = JSON.parse(fs.readFileSync(path.join(dir, other.body.workspaceId, "workspace.json"), "utf8"))
    assert.equal(JSON.stringify(otherFile).indexOf("status-later-fictional"), -1)
    assert.equal(stored.events.filter((event) => event.kind === "source_snapshot" && event.requestId === requestId).length, 1)
  } finally {
    server.kill()
  }
})

test("P3 historical P2 snapshots stay readable", () => {
  const ctx = open("ecpd")
  const file = path.join(ctx.dir, ctx.id, "workspace.json")
  const journal = JSON.parse(fs.readFileSync(file, "utf8"))
  journal.schema = "sentinel.workspace.v0.2.p2"
  const snapshot = journal.events.filter((event) => event.kind === "source_snapshot").pop()
  snapshot.files["cases.json"] = { retrievalScope: { state: "unknown" }, cases: [] }
  snapshot.files["jira.json"] = { retrievalScope: { state: "unknown" }, issues: [] }
  snapshot.files["cases.json"].cases.push({ caseId: "SF-HIST-1", accountId: "ACCT-ECPD-FICTION" })
  fs.writeFileSync(file, JSON.stringify(journal))
  const resumed = resumeWorkspace(ctx.dir, ctx.id, path.join(ctx.dir, "hist-out"), "hist-p2")
  assert.equal(resumed.ok, true, (resumed.errors || []).join(";"))
  const preserved = JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.p2.json"), "utf8"))
  assert.equal(JSON.stringify(preserved).indexOf("SF-HIST-1") !== -1, true)
  const live = JSON.parse(fs.readFileSync(file, "utf8"))
  assert.equal(JSON.stringify(live.events.filter((event) => event.eventId === snapshot.eventId)[0]).indexOf("SF-HIST-1") !== -1, true)
  const seen = previewActivities(ctx.dir, ctx.id)
  assert.equal(JSON.stringify(seen.state).indexOf("SF-HIST-1"), -1)
})
