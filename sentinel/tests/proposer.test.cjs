const assert = require("assert")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { spawn } = require("child_process")
const { test } = require("node:test")
const { run } = require("../dist/engine.js")
const { defaultProposer, NOT_A_DECISION, NO_RECOMMENDATION } = require("../dist/proposer.js")
const { configureSources, createWorkspace, previewActivities, resumeWorkspace, submitAct } = require("../dist/workspace.js")

const root = path.resolve(__dirname, "..")
const outRoot = path.join(os.tmpdir(), "sentinel-proposer")
const identityOnly = path.join(root, "fixtures", "ecpd-identity-only")

function stateOf(result) {
  return JSON.parse(fs.readFileSync(path.join(result.outDir, "state.json"), "utf8"))
}

function go(fixture, proposer, extra) {
  return run({ fixtureDir: path.join(root, "fixtures", fixture), outRoot, runId: "p4-" + fixture, proposer, ...(extra || {}) })
}

test("P4-001 the default proposer preserves accepted outcomes and stable ids", () => {
  const full = go("ecpd-full")
  const again = go("ecpd-full")
  const partial = go("ecpd-restored")
  const blocked = go("ecpd")
  assert.equal(full.ok, true, full.errors.join(";"))
  assert.equal(stateOf(full).stoppingPoint, "standing_recorded_simulated")
  assert.equal(stateOf(full).operationalAssessment, "supported")
  assert.equal(stateOf(partial).stoppingPoint, "closure_blocked_simulated")
  assert.equal(stateOf(partial).operationalAssessment, "not_supported")
  assert.equal(stateOf(blocked).stoppingPoint, "closure_blocked_simulated")
  assert.deepEqual(stateOf(full).actionIds, stateOf(again).actionIds)
  assert.deepEqual(stateOf(full).intelligence.quickWins.map((item) => item.actionId), stateOf(again).intelligence.quickWins.map((item) => item.actionId))
  assert.equal(stateOf(full).intelligence.proposerId, "sentinel.deterministic")
  assert.equal(stateOf(full).intelligence.mode, "deterministic_structured_evidence")
  assert.equal(stateOf(full).intelligence.cutoff, "2026-11-02T11:20:00-05:00")
  const quiet = go("ecpd-no-acts")
  const called = []
  const gated = run({
    fixtureDir: path.join(root, "fixtures", "ecpd-no-acts"),
    outRoot,
    runId: "p4-gate",
    proposer() {
      called.push("called")
      return {}
    },
  })
  assert.equal(quiet.ok, true, quiet.errors.join(";"))
  assert.equal(gated.ok, true, gated.errors.join(";"))
  assert.deepEqual(called, [])
  assert.equal(fs.readFileSync(path.join(root, "src", "engine.ts"), "utf8").includes('from "./classify"'), false)
})

test("P4-002 a replacement proposer is checked and cannot govern", () => {
  const accepted = run({
    fixtureDir: identityOnly,
    outRoot,
    runId: "p4-stub",
    workspaceId: "ws-ecpd",
    agencyId: "ecpd",
    proposer(input) {
      const bundle = defaultProposer(input)
      bundle.proposerId = "sentinel.stub"
      bundle.proposerVersion = "test"
      bundle.actions = bundle.actions.concat([{
        actionId: "stubaction01",
        ruleId: "RULE-STUB",
        sourceType: "case",
        sourceId: "SF-ECPD-01",
        track: "A",
        severity: "unknown",
        complexity: "quick",
        acceptanceCriteria: "The stub proposal stays a recommendation.",
        evidenceIds: ["SF-ECPD-01"],
      }])
      return bundle
    },
  })
  assert.equal(accepted.ok, true, accepted.errors.join(";"))
  const acceptedState = stateOf(accepted)
  assert.equal(acceptedState.intelligence.proposerId, "sentinel.stub")
  assert.equal(acceptedState.intelligence.rejected, false)
  assert.ok(acceptedState.intelligence.quickWins.some((item) => item.actionId === "stubaction01"))
  assert.equal(acceptedState.closure.decision, "not_attempted")

  const malformed = run({ fixtureDir: identityOnly, outRoot, runId: "p4-malformed", proposer() { return "not-a-proposal" } })
  assert.equal(malformed.ok, true, malformed.errors.join(";"))
  assert.equal(stateOf(malformed).intelligence.rejected, true)
  assert.match(stateOf(malformed).intelligence.failures.join(" "), /malformed/)

  const unsupported = run({
    fixtureDir: identityOnly,
    outRoot,
    runId: "p4-unsupported",
    proposer(input) {
      const bundle = defaultProposer(input)
      bundle.recommendation = "standard support"
      return bundle
    },
  })
  assert.equal(stateOf(unsupported).intelligence.rejected, true)
  assert.match(stateOf(unsupported).intelligence.failures.join(" "), /not supported/)
  assert.equal(stateOf(unsupported).recommendation, NO_RECOMMENDATION)

  const crossed = run({
    fixtureDir: identityOnly,
    outRoot,
    runId: "p4-crossed",
    workspaceId: "ws-ecpd",
    agencyId: "ecpd",
    proposer(input) {
      const bundle = defaultProposer(input)
      bundle.conditions = bundle.conditions.map((condition) => condition.name === "Dissatisfaction"
        ? { ...condition, result: "met", evidenceIds: ["SF-NPFA-01"], reason: "explicit tag" }
        : condition)
      return bundle
    },
  })
  assert.equal(stateOf(crossed).intelligence.rejected, true)
  assert.match(stateOf(crossed).intelligence.failures.join(" "), /outside the workspace/)
  assert.equal(JSON.stringify(stateOf(crossed).intelligence.conditions).includes("SF-NPFA-01"), false)

  const late = run({
    fixtureDir: identityOnly,
    outRoot,
    runId: "p4-late",
    proposer(input) {
      const bundle = defaultProposer(input)
      bundle.conditions = bundle.conditions.map((condition) => condition.name === "Dissatisfaction"
        ? { ...condition, result: "met", evidenceIds: ["tag-workaround-open"], reason: "explicit tag" }
        : condition)
      return bundle
    },
  })
  assert.equal(stateOf(late).intelligence.rejected, true)
  assert.match(stateOf(late).intelligence.failures.join(" "), /after the assessment cutoff/)
  assert.equal(JSON.stringify(stateOf(late).conditions || stateOf(late).intelligence.conditions).includes("tag-workaround-open"), false)

  const hostile = run({
    fixtureDir: identityOnly,
    outRoot,
    runId: "p4-hostile",
    proposer(input) {
      return { ...defaultProposer(input), closure: "applied", standing: "supported", disposition: "resolved", satisfaction: "satisfied", formalApproval: true }
    },
  })
  const hostileState = stateOf(hostile)
  assert.equal(hostileState.intelligence.rejected, true)
  assert.match(hostileState.intelligence.failures.join(" "), /governance/)
  assert.notEqual(hostileState.closure.decision, "applied")
  assert.equal(hostileState.satisfaction.outcome, "unknown")
  assert.equal(hostile.stoppingPoint === "standing_recorded_simulated", false)

  const crashed = run({ fixtureDir: identityOnly, outRoot, runId: "p4-crash", proposer() { throw new Error("proposer exploded") } })
  assert.equal(crashed.ok, true, crashed.errors.join(";"))
  assert.match(stateOf(crashed).intelligence.failures.join(" "), /proposer failed/)
  assert.notEqual(stateOf(crashed).closure.decision, "applied")
  assert.equal(stateOf(crashed).recommendation, NO_RECOMMENDATION)
})

test("P4-004 missing evidence stays unknown and history is not rewritten", () => {
  const quiet = go("npfa")
  assert.equal(quiet.ok, true, quiet.errors.join(";"))
  const view = stateOf(quiet).intelligence
  assert.ok(view.conditions.some((condition) => condition.result === "unknown"))
  assert.equal(view.recommendation, NO_RECOMMENDATION)
  assert.ok(view.missing.length > 0)
  assert.ok(view.limitations.indexOf(NOT_A_DECISION) !== -1)
  const first = run({ fixtureDir: identityOnly, outRoot, runId: "p4-history" })
  const before = fs.readFileSync(path.join(first.outDir, "assessment.md"), "utf8")
  const replacement = run({
    fixtureDir: identityOnly,
    outRoot,
    runId: "p4-history-next",
    proposer(input) {
      const bundle = defaultProposer(input)
      bundle.proposerId = "sentinel.stub"
      return bundle
    },
  })
  assert.equal(fs.readFileSync(path.join(first.outDir, "assessment.md"), "utf8"), before)
  assert.equal(stateOf(first).intelligence.proposerId, "sentinel.deterministic")
  assert.equal(stateOf(replacement).intelligence.proposerId, "sentinel.stub")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p4-journal-"))
  const created = createWorkspace(dir, "ecpd")
  const configured = configureSources(dir, created.workspaceId, "ecpd-full", created.revision, "req-aaaaaaaaaaaaaaaa")
  let revision = configured.revision
  for (const action of ["manual_activation", "identity_confirmation"]) {
    const preview = previewActivities(dir, created.workspaceId)
    const activity = preview.activities.filter((item) => item.action === action && item.available)[0]
    const recorded = submitAct(dir, created.workspaceId, {
      expectedRevision: revision,
      requestId: action === "manual_activation" ? "req-bbbbbbbbbbbbbbbb" : "req-cccccccccccccccc",
      action,
      actorRole: activity.roles[0],
      evidenceIds: activity.targets[0].evidenceIds,
      targetType: activity.targets[0].targetType,
      targetId: activity.targets[0].id,
    })
    assert.equal(recorded.outcome, "applied", action + (recorded.errors || []).join(";"))
    revision = recorded.revision
  }
  const journal = JSON.parse(fs.readFileSync(path.join(dir, created.workspaceId, "workspace.json"), "utf8"))
  const report = journal.events.filter((event) => event.kind === "report_snapshot").pop()
  const decisions = journal.events.filter((event) => event.kind === "decision_recorded")
  resumeWorkspace(dir, created.workspaceId, path.join(dir, "out"), "p4-resume")
  const after = JSON.parse(fs.readFileSync(path.join(dir, created.workspaceId, "workspace.json"), "utf8"))
  assert.deepEqual(after.events.filter((event) => event.eventId === report.eventId)[0], report)
  assert.deepEqual(after.events.filter((event) => event.kind === "decision_recorded" && decisions.some((item) => item.eventId === event.eventId)), decisions)
})

test("P4-006 browser and CLI assessments match", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p4-parity-"))
  const created = createWorkspace(dir, "ecpd")
  const configured = configureSources(dir, created.workspaceId, "ecpd-full", created.revision, "req-dddddddddddddddd")
  let revision = configured.revision
  for (const action of ["manual_activation", "identity_confirmation"]) {
    const preview = previewActivities(dir, created.workspaceId)
    const activity = preview.activities.filter((item) => item.action === action && item.available)[0]
    const recorded = submitAct(dir, created.workspaceId, {
      expectedRevision: revision,
      requestId: action === "manual_activation" ? "req-eeeeeeeeeeeeeeee" : "req-ffffffffffffffff",
      action,
      actorRole: activity.roles[0],
      evidenceIds: activity.targets[0].evidenceIds,
      targetType: activity.targets[0].targetType,
      targetId: activity.targets[0].id,
    })
    assert.equal(recorded.outcome, "applied", recorded.refusalReason)
    revision = recorded.revision
  }
  const library = previewActivities(dir, created.workspaceId)
  const brief = (record) => ({
    proposerId: record.proposerId,
    cutoff: record.cutoff,
    recommendation: record.recommendation,
    rejected: record.rejected,
    conditions: record.conditions.map((condition) => condition.name + " " + condition.result),
    quick: record.quickWins.map((item) => item.sourceId).sort(),
    core: record.coreInvestigations.map((item) => item.sourceId).sort(),
    routine: record.routineSupport.map((item) => item.sourceId).sort(),
  })
  const child = spawn(process.execPath, [
    path.join(root, "dist", "cli.js"),
    "--out", path.join(dir, "inspect"),
    "--workspace-root", dir,
    "--workspace", created.workspaceId,
    "--inspect",
  ], { cwd: root })
  let text = ""
  child.stdout.on("data", (chunk) => { text += chunk })
  child.stderr.on("data", (chunk) => { text += chunk })
  const code = await new Promise((resolve) => child.on("exit", resolve))
  assert.equal(code, 0, text)
  const inspected = JSON.parse(text)
  assert.deepEqual(brief(inspected.intelligence), brief(library.state.intelligence))
  assert.equal(inspected.revision, library.revision)
  const port = 4736
  const server = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: String(port), SENTINEL_WORKSPACES: dir },
  })
  await new Promise((resolve) => server.stdout.once("data", resolve))
  try {
    const body = await new Promise((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port, path: "/api/activities?workspaceId=" + created.workspaceId, method: "GET" }, (response) => {
        const chunks = []
        response.on("data", (chunk) => chunks.push(chunk))
        response.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))))
      })
      request.on("error", reject)
      request.end()
    })
    assert.deepEqual(brief(body.state.intelligence), brief(library.state.intelligence))
    assert.match(JSON.stringify(body.state.intelligence.limitations), /not a confirmed decision/)
  } finally {
    server.kill()
  }
})
