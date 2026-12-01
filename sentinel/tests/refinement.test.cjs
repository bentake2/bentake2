const assert = require("assert")
const { execFileSync } = require("child_process")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { test } = require("node:test")
const { run } = require("../dist/engine.js")

const root = path.join(__dirname, "..")
const outRoot = path.join(os.tmpdir(), "sentinel-refinement")

function go(fixture, runId) {
  return run({ fixtureDir: path.join(root, "fixtures", fixture), outRoot, runId })
}

function read(result, name) {
  return fs.readFileSync(path.join(result.outDir, name), "utf8")
}

function stateOf(result) {
  return JSON.parse(read(result, "state.json"))
}

function copy(fixture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-refine-"))
  fs.cpSync(path.join(root, "fixtures", fixture), dir, { recursive: true })
  return dir
}

test("REF full restoration closes without inventing resolution or Engineering acceptance", () => {
  const result = go("ecpd-full", "ref-full")
  assert.equal(result.ok, true, result.errors.join(";"))
  const state = stateOf(result)
  assert.equal(state.stoppingPoint, "standing_recorded_simulated")
  assert.equal(state.operationalAssessment, "supported")
  assert.equal(state.closure.decision, "applied")
  assert.equal(state.closure.exception, false)
  assert.equal(state.satisfaction.reviewRecorded, true)
  assert.equal(state.satisfaction.outcome, "conditional_acceptance")
  assert.equal(state.concerns.every((row) => row.disposition === "mitigated"), true)
  assert.equal(state.concerns.some((row) => row.id === "JIRA-ECPD-441" && row.reason === "workaround_validated_not_resolved"), true)
  const duties = Object.fromEntries(state.responsibilities.map((row) => [row.duty, row.status]))
  assert.equal(duties["Technical Support coordination"], "confirmed")
  assert.equal(duties["Engineering investigation and remediation"], "outstanding")
  assert.equal(duties["Engineering delivery commitment"], "outstanding")
  assert.match(read(result, "jira.md"), /JIRA-ECPD-441 class documented_bug delivery null/)
  assert.match(read(result, "jira.md"), /resolution none/)
  assert.match(read(result, "standing.md"), /Engineering acceptance was not inferred/)
  assert.match(read(result, "closure-readiness.md"), /Ready: no/)
  assert.doesNotMatch(read(result, "closure-readiness.md"), /SF-ECPD-01 mitigated/)
  assert.match(read(result, "standing.md"), /SF-ECPD-01 mitigated/)
  assert.equal(state.routineActionIds.some((id) => state.escalationQuickWinIds.indexOf(id) !== -1), false)
  const cli = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-refine-cli-"))
  execFileSync(process.execPath, ["dist/cli.js", "--fixture", "fixtures/ecpd-full", "--out", cli, "--run-id", "cli-full"], { cwd: root })
  assert.equal(read(result, "standing.md"), fs.readFileSync(path.join(cli, "cli-full", "standing.md"), "utf8"))
})

test("REF partial and unsuccessful restoration stay blocked and keep every disposition", () => {
  const partial = go("ecpd-restored", "ref-partial")
  const failed = go("ecpd", "ref-failed")
  const partialState = stateOf(partial)
  const failedState = stateOf(failed)
  assert.equal(partialState.stoppingPoint, "closure_blocked_simulated")
  assert.equal(failedState.stoppingPoint, "closure_blocked_simulated")
  assert.equal(partialState.operationalAssessment, "not_supported")
  assert.equal(failedState.operationalAssessment, "not_supported")
  assert.equal(partialState.concerns.some((row) => row.disposition === "mitigated"), true)
  assert.equal(partialState.concerns.some((row) => row.disposition === "outstanding"), true)
  assert.equal(partialState.concerns.some((row) => row.disposition === "unknown"), true)
  assert.equal(failedState.concerns.some((row) => row.id === "JIRA-ECPD-441" && row.disposition === "outstanding"), true)
  assert.match(read(failed, "standing.md"), /This is not a successful lifecycle transition/)
  assert.match(read(partial, "standing.md"), /This is not a successful lifecycle transition/)
})

test("REF a removed mitigation leaves that concern outstanding and blocks closure", () => {
  const dir = copy("ecpd-full")
  const tags = JSON.parse(fs.readFileSync(path.join(dir, "tags.json"), "utf8"))
  tags.tags = tags.tags.filter((row) => row.targetId !== "SF-ECPD-05")
  fs.writeFileSync(path.join(dir, "tags.json"), JSON.stringify(tags))
  const status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"))
  status.updates = status.updates.filter((row) => row.targetId !== "SF-ECPD-05")
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(status))
  const result = run({ fixtureDir: dir, outRoot, runId: "ref-one-open" })
  assert.equal(result.ok, true, result.errors.join(";"))
  const state = stateOf(result)
  assert.equal(state.closure.decision, "blocked")
  assert.equal(state.operationalAssessment, "not_supported")
  assert.equal(state.concerns.find((row) => row.id === "SF-ECPD-05").disposition, "outstanding")
  assert.equal(state.concerns.find((row) => row.id === "SF-ECPD-01").disposition, "mitigated")
})

test("REF satisfaction presence is not satisfaction outcome", () => {
  const dir = copy("ecpd-full")
  const acts = JSON.parse(fs.readFileSync(path.join(dir, "acts.json"), "utf8"))
  delete acts.acts.find((item) => item.action === "satisfaction_review").satisfactionOutcome
  fs.writeFileSync(path.join(dir, "acts.json"), JSON.stringify(acts))
  const status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"))
  status.updates = status.updates.filter((row) => row.disposition !== "satisfaction_conditional")
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(status))
  const result = run({ fixtureDir: dir, outRoot, runId: "ref-sat" })
  const state = stateOf(result)
  assert.equal(state.satisfaction.reviewRecorded, true)
  assert.equal(state.satisfaction.outcome, "unknown")
  assert.equal(state.closure.decision, "blocked")
  assert.match(state.closure.blockers.join(" "), /satisfaction outcome is unknown/)
})

test("REF missing Technical Support coordination blocks closure", () => {
  const dir = copy("ecpd-full")
  const acts = JSON.parse(fs.readFileSync(path.join(dir, "acts.json"), "utf8"))
  acts.acts = acts.acts.filter((item) => item.action !== "support_acceptance")
  fs.writeFileSync(path.join(dir, "acts.json"), JSON.stringify(acts))
  const result = run({ fixtureDir: dir, outRoot, runId: "ref-owner" })
  const state = stateOf(result)
  assert.equal(state.closure.decision, "blocked")
  assert.equal(state.responsibilities.find((row) => row.duty === "Technical Support coordination").status, "outstanding")
  assert.match(state.closure.blockers.join(" "), /technical support coordination is not confirmed/)
})

test("REF a transfer tag alone does not transfer or close", () => {
  const dir = copy("ecpd")
  const tags = JSON.parse(fs.readFileSync(path.join(dir, "tags.json"), "utf8"))
  tags.tags.push({
    tagId: "tag-transfer-only",
    targetType: "case",
    targetId: "SF-ECPD-02",
    tag: "operational_transfer",
    appliedBy: "source",
    eventAt: "2026-11-22T12:00:00-05:00",
    evidenceAvailableAt: "2026-11-22T12:00:00-05:00",
  })
  fs.writeFileSync(path.join(dir, "tags.json"), JSON.stringify(tags))
  const result = run({ fixtureDir: dir, outRoot, runId: "ref-transfer" })
  const state = stateOf(result)
  const concern = state.concerns.find((row) => row.id === "SF-ECPD-02")
  assert.equal(concern.disposition, "outstanding")
  assert.equal(concern.reason, "transfer_tag_without_acceptance")
  assert.equal(state.closure.decision, "blocked")
  assert.notEqual(state.operationalAssessment, "supported")
})

test("REF a closure exception does not create positive standing", () => {
  const dir = copy("ecpd-full")
  const tags = JSON.parse(fs.readFileSync(path.join(dir, "tags.json"), "utf8"))
  tags.tags = tags.tags.filter((row) => row.targetId !== "SF-ECPD-04")
  fs.writeFileSync(path.join(dir, "tags.json"), JSON.stringify(tags))
  const status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"))
  status.updates = status.updates.filter((row) => row.targetId !== "SF-ECPD-04")
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(status))
  const acts = JSON.parse(fs.readFileSync(path.join(dir, "acts.json"), "utf8"))
  const closure = acts.acts.find((item) => item.action === "closure")
  acts.acts.splice(acts.acts.indexOf(closure), 0, {
    actId: "act-exception",
    action: "closure_exception",
    actorRole: "fictional_manager",
    at: "2026-11-24T15:30:00-05:00",
    evidenceIds: ["SF-ECPD-04"],
    fictionalSimulation: true,
    correctsActId: { state: "null" },
    targetId: { state: "null" },
    targetType: "concern",
  })
  fs.writeFileSync(path.join(dir, "acts.json"), JSON.stringify(acts))
  const result = run({ fixtureDir: dir, outRoot, runId: "ref-exception" })
  assert.equal(result.ok, true, result.errors.join(";"))
  const state = stateOf(result)
  assert.equal(state.closure.decision, "applied")
  assert.equal(state.closure.exception, true)
  assert.equal(state.operationalAssessment, "not_supported")
  assert.equal(state.concerns.find((row) => row.id === "SF-ECPD-04").disposition, "outstanding")
})

test("REF ambiguous identity and missing formal approval do not close", () => {
  const ambiguous = go("ambiguous", "ref-ambiguous")
  assert.equal(ambiguous.stoppingPoint, "blocked_identity")
  assert.equal(ambiguous.files.includes("closure-report.md"), false)
  const identified = go("ecpd-identity-only", "ref-identity")
  assert.equal(identified.stoppingPoint, "qualification_drafted")
  assert.equal(identified.files.includes("closure-report.md"), false)
  const dir = copy("ecpd")
  const acts = JSON.parse(fs.readFileSync(path.join(dir, "acts.json"), "utf8"))
  acts.acts = acts.acts.filter((item) => item.action !== "formal_escalation_approval")
  fs.writeFileSync(path.join(dir, "acts.json"), JSON.stringify(acts))
  const missing = run({ fixtureDir: dir, outRoot, runId: "ref-no-formal" })
  assert.equal(missing.ok, false)
  assert.match(missing.errors.join(" "), /not valid before formal escalation/)
})
