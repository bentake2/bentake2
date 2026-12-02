const assert = require("assert")
const { execFileSync } = require("child_process")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { test } = require("node:test")
const { run } = require("../dist/engine.js")
const { resumeWorkspace, saveSnapshot } = require("../dist/workspace.js")

const root = path.join(__dirname, "..")
const node = process.execPath

function freshRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p1-"))
}

function stateOf(result) {
  return JSON.parse(fs.readFileSync(path.join(result.outDir, "state.json"), "utf8"))
}

function comparable(state) {
  return {
    stoppingPoint: state.stoppingPoint,
    operationalAssessment: state.operationalAssessment,
    closure: state.closure,
    concerns: state.concerns,
    responsibilities: state.responsibilities,
    satisfaction: state.satisfaction,
  }
}

test("P1 a saved workspace resumes the same engine result in a later call", () => {
  const dir = freshRoot()
  const saved = saveSnapshot(dir, "ecpd-full", path.join(root, "fixtures", "ecpd-full"))
  assert.equal(saved.ok, true, saved.errors.join(";"))
  const direct = run({
    fixtureDir: path.join(root, "fixtures", "ecpd-full"),
    outRoot: path.join(dir, "out-direct"),
    runId: "direct-full",
  })
  const resumed = resumeWorkspace(dir, "ecpd-full", path.join(dir, "out-resume"), "resume-full")
  assert.equal(direct.ok, true, direct.errors.join(";"))
  assert.equal(resumed.ok, true, resumed.errors.join(";"))
  assert.equal(resumed.recomputed, true)
  assert.deepEqual(comparable(stateOf(resumed)), comparable(stateOf(direct)))
  const standing = fs.readFileSync(path.join(resumed.outDir, "standing.md"), "utf8")
  assert.match(standing, /Production standing: unresolved/)
  assert.match(standing, /Score: none/)
  const journal = JSON.parse(fs.readFileSync(path.join(dir, "ecpd-full", "workspace.json"), "utf8"))
  assert.equal(journal.recordClass, "local_fictional")
  assert.equal(journal.archive, false)
  assert.equal(journal.gate, "open")
  assert.equal(JSON.stringify(journal).indexOf("\"score\""), -1)
})

test("P1 a stored disposition is not trusted", () => {
  const dir = freshRoot()
  const saved = saveSnapshot(dir, "ecpd", path.join(root, "fixtures", "ecpd"))
  assert.equal(saved.ok, true, saved.errors.join(";"))
  const file = path.join(dir, "ecpd", "workspace.json")
  const journal = JSON.parse(fs.readFileSync(file, "utf8"))
  journal.operationalAssessment = "supported"
  journal.stoppingPoint = "standing_simulated"
  fs.writeFileSync(file, JSON.stringify(journal))
  const resumed = resumeWorkspace(dir, "ecpd", path.join(dir, "out"), "resume-tamper")
  assert.equal(resumed.ok, true, resumed.errors.join(";"))
  const state = stateOf(resumed)
  assert.equal(state.operationalAssessment, "not_supported")
  assert.equal(state.stoppingPoint, "closure_blocked_simulated")
  assert.notEqual(state.stoppingPoint, "standing_simulated")
})

test("P1 a corrupt workspace recovers from the last complete copy", () => {
  const dir = freshRoot()
  assert.equal(saveSnapshot(dir, "npfa", path.join(root, "fixtures", "npfa")).ok, true)
  const file = path.join(dir, "npfa", "workspace.json")
  fs.writeFileSync(file, "{ this is not json")
  const resumed = resumeWorkspace(dir, "npfa", path.join(dir, "out"), "resume-recover")
  assert.equal(resumed.ok, true, resumed.errors.join(";"))
  assert.equal(stateOf(resumed).stoppingPoint, "qualification_drafted")
})

test("P1 unsafe paths, scores, and a second workspace stay contained", () => {
  const dir = freshRoot()
  const escaped = saveSnapshot(dir, "../ecpd", path.join(root, "fixtures", "ecpd"))
  assert.equal(escaped.ok, false)
  assert.match(escaped.errors.join(" "), /not safe/)
  assert.equal(saveSnapshot(dir, "ecpd", path.join(root, "fixtures", "ecpd")).ok, true)
  assert.equal(saveSnapshot(dir, "ecpd-full", path.join(root, "fixtures", "ecpd-full")).ok, true)
  const file = path.join(dir, "ecpd", "workspace.json")
  const journal = JSON.parse(fs.readFileSync(file, "utf8"))
  journal.score = 10
  fs.writeFileSync(file, JSON.stringify(journal))
  fs.writeFileSync(file + ".bak", JSON.stringify(journal))
  const rejected = resumeWorkspace(dir, "ecpd", path.join(dir, "out"), "resume-score")
  assert.equal(rejected.ok, false)
  assert.match(rejected.errors.join(" "), /not allowed|cannot be recovered/)
  const other = resumeWorkspace(dir, "ecpd-full", path.join(dir, "out-full"), "resume-other")
  assert.equal(other.ok, true, other.errors.join(";"))
  assert.equal(stateOf(other).operationalAssessment, "supported")
})

test("P1 the CLI resume is a separate process from the save", () => {
  const dir = freshRoot()
  const out = path.join(dir, "cli-out")
  execFileSync(node, [
    "dist/cli.js",
    "--fixture", path.join("fixtures", "ecpd-restored"),
    "--workspace", "ecpd-restored",
    "--workspace-root", dir,
    "--out", out,
    "--run-id", "cli-save",
  ], { cwd: root })
  const resumed = execFileSync(node, [
    "dist/cli.js",
    "--workspace", "ecpd-restored",
    "--workspace-root", dir,
    "--out", out,
    "--run-id", "cli-resume",
  ], { cwd: root, encoding: "utf8" })
  assert.match(resumed, /stopping point: closure_blocked_simulated/)
  assert.match(resumed, /resumed workspace: ecpd-restored/)
  const events = JSON.parse(fs.readFileSync(path.join(dir, "ecpd-restored", "workspace.json"), "utf8")).events
  assert.equal(events[0].kind, "source_snapshot")
  assert.equal(events[events.length - 1].kind, "resume_recorded")
  assert.equal(events.some((event) => event.kind === "source_snapshot" && event.seq !== 1), false)
})
