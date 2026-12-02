const assert = require("assert")
const crypto = require("crypto")
const fs = require("fs")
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
} = require("../dist/adapters.js")
const {
  WORKSPACE_SCHEMA,
  WORKSPACE_SCHEMA_P1,
  WORKSPACE_SCHEMA_P2,
  appendLaterEvidence,
  configureSources,
  createWorkspace,
  previewActivities,
  resumeWorkspace,
  submitAct,
} = require("../dist/workspace.js")

const root = path.join(__dirname, "..")
const ecpd = path.join(root, "fixtures", "ecpd-full")

function req() {
  return "req-" + crypto.randomBytes(8).toString("hex")
}

function context(accountId) {
  return { workspaceId: "ws-aaaaaaaaaaaaaaaa", agencyId: "ecpd", accountId }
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
