const assert = require("assert")
const crypto = require("crypto")
const { spawn, spawnSync } = require("child_process")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { test } = require("node:test")
const { agencyHistoryReport } = require("../dist/narrative.js")
const { appendLaterEvidence, configureSources, createWorkspace, generateReport, previewActivities, readSavedReport, recoverPreservedP6, rollbackToP5, saveNewSnapshot, submitAct, submitDesk } = require("../dist/workspace.js")

const root = path.resolve(__dirname, "..")
const PROGRESS = "2026-11-06T17:00:00-05:00"
const INITIAL = "2026-11-02T11:20:00-05:00"
const CLOSURE = "2026-11-20T17:00:00-05:00"
const FINAL = "2026-11-24T17:00:00-05:00"
const LATER = "Technical Support validated the published workaround on this case during a later fictional observation."
let requestCount = 0

function req() {
  requestCount += 1
  return "req-" + requestCount.toString(16).padStart(16, "a")
}

function openWorkspace(dataset, dir) {
  const base = dir || fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p6-"))
  const created = createWorkspace(base, "ecpd")
  assert.equal(created.ok, true, created.errors.join(";"))
  const session = { dir: base, id: created.workspaceId, revision: created.revision }
  const configured = configureSources(base, session.id, dataset, session.revision, req())
  assert.equal(configured.ok, true, configured.errors.join(";"))
  session.revision = configured.revision
  for (const action of ["manual_activation", "identity_confirmation"]) {
    const recorded = submitAvailable(session, action)
    assert.equal(recorded.outcome, "applied", action + " " + recorded.refusalReason)
  }
  return session
}

function viewOf(session) {
  const view = previewActivities(session.dir, session.id)
  assert.equal(view.ok, true, (view.errors || []).join(";"))
  session.revision = view.revision
  return view
}

function submitAvailable(session, action) {
  const view = viewOf(session)
  const activity = view.activities.filter((item) => item.action === action && item.available && item.targets.length)[0]
  assert.ok(activity, "no available " + action)
  const target = activity.targets[0]
  const body = {
    expectedRevision: view.revision,
    requestId: req(),
    action,
    actorRole: activity.roles[0],
    evidenceIds: target.evidenceIds.slice(),
    targetType: target.targetType,
    targetId: target.id ? target.id : null,
  }
  if (action === "satisfaction_review") body.satisfactionOutcome = "conditional_acceptance"
  const result = submitAct(session.dir, session.id, body)
  if (result.revision) session.revision = result.revision
  return result
}

function advance(session, stopBefore) {
  for (let step = 0; step < 40; step += 1) {
    const view = viewOf(session)
    const handoff = view.activities.filter((item) => item.action === "urgent_handoff_acceptance" && item.available && item.targets.length)[0]
    const next = handoff || view.activities.filter((item) => item.available && item.targets.length && item.action !== stopBefore)[0]
    if (!next) return view
    const result = submitAvailable(session, next.action)
    if (result.outcome !== "applied") return viewOf(session)
  }
  return viewOf(session)
}

function journal(session) {
  return JSON.parse(fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8"))
}

function decisions(session) {
  return journal(session).events.filter((event) => event.kind === "decision_recorded").map((event) => ({
    eventId: event.eventId,
    action: event.action,
    outcome: event.outcome,
    at: event.at,
    refusalReason: event.refusalReason,
  }))
}

function generate(session, reportType, cutoff) {
  const result = generateReport(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: req(),
    reportType,
    cutoff,
  })
  assert.equal(result.ok, true, result.errors.join(";"))
  session.revision = result.revision
  return result
}

function note(session, text) {
  const view = viewOf(session)
  const task = view.desk.tasks.filter((item) => item.evidenceIds.length)[0] || view.desk.tasks[0]
  const recorded = submitDesk(session.dir, session.id, {
    expectedRevision: view.revision,
    requestId: req(),
    command: "note",
    actorRole: "technical_support",
    targetType: "task",
    targetId: task.id,
    text,
    evidenceIds: task.evidenceIds.slice(0, 1),
    status: "",
    dueAt: null,
  })
  assert.equal(recorded.ok, true, recorded.errors.join(";"))
  session.revision = recorded.revision
  return recorded
}

test("on-demand reports reuse the narrative writer and do not change lifecycle decisions", () => {
  const session = openWorkspace("ecpd-restored")
  const before = viewOf(session)
  const beforeDecisions = decisions(session)
  const progress = generate(session, "progress", PROGRESS)
  const after = viewOf(session)
  assert.equal(after.state.stoppingPoint, before.state.stoppingPoint)
  assert.deepEqual(decisions(session), beforeDecisions)
  assert.equal(progress.status, "draft")
  assert.match(progress.content, /Report availability is not operational completion/)
  assert.match(progress.content, /This draft is not posted/)
  assert.match(progress.content, /Operator records at this cutoff/)
  assert.doesNotMatch(progress.content, /employee score|health index|inactivity score|fabricated resolution/)
  assert.match(fs.readFileSync(path.join(root, "demo-ui", "server.cjs"), "utf8"), /generateReport\(/)
  assert.doesNotMatch(fs.readFileSync(path.join(root, "demo-ui", "public", "app.js"), "utf8"), /composeSavedReport|## 1\. Executive summary/)
  assert.equal(fs.readFileSync(path.join(root, "demo-ui", "public", "app.js"), "utf8").includes("innerHTML"), false)
})

test("CLI and library reports match, and a second request does not overwrite the first", () => {
  const session = openWorkspace("ecpd-restored")
  const first = generate(session, "progress", PROGRESS)
  const out = path.join(session.dir, "export")
  const child = spawnSync(process.execPath, [
    path.join(root, "dist", "cli.js"),
    "--out", out,
    "--workspace-root", session.dir,
    "--workspace", session.id,
    "--report-type", "progress",
    "--report-revision", session.revision,
    "--report-request", req(),
    "--report-cutoff", PROGRESS,
  ], { cwd: root, encoding: "utf8" })
  assert.equal(child.status, 0, child.stderr)
  const cli = JSON.parse(child.stdout)
  assert.equal(cli.content, first.content)
  assert.notEqual(cli.reportId, first.reportId)
  assert.equal(fs.readFileSync(path.join(out, cli.reportId + ".md"), "utf8"), cli.content)
  assert.equal(readSavedReport(session.dir, session.id, first.reportId).content, first.content)
  const stored = journal(session).events.filter((event) => event.kind === "saved_report")
  assert.equal(stored.length, 2)
  assert.equal(stored[0].content, first.content)
})

test("historical cutoffs omit later evidence, later desk notes, and a later closure", () => {
  const session = openWorkspace("ecpd-restored")
  note(session, "<script>alert(1)</script> operator note stays a note")
  const early = generate(session, "progress", INITIAL)
  const middle = generate(session, "historical", CLOSURE)
  assert.doesNotMatch(early.content, /operator note stays a note/)
  assert.match(middle.content, /operator note stays a note/)
  assert.doesNotMatch(middle.content, /<script/)
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const refused = submitAvailable(session, "closure")
  assert.equal(refused.outcome, "refused")
  const refusedReport = generate(session, "historical", CLOSURE)
  assert.match(refusedReport.content, /refused closure/)
  const refusedEvent = journal(session).events.filter((event) => event.kind === "decision_recorded" && event.action === "closure")[0]
  const appended = appendLaterEvidence(session.dir, session.id, session.revision, req())
  assert.equal(appended.ok, true, appended.errors.join(";"))
  session.revision = appended.revision
  assert.equal(readSavedReport(session.dir, session.id, middle.reportId).content, middle.content)
  assert.doesNotMatch(readSavedReport(session.dir, session.id, middle.reportId).content, new RegExp(LATER.replace(/[.]/g, "\\.")))
  const later = generate(session, "historical", FINAL)
  assert.match(later.content, new RegExp(LATER.replace(/[.]/g, "\\.")))
  assert.doesNotMatch(readSavedReport(session.dir, session.id, refusedReport.reportId).content, /applied closure/)
  for (const action of ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"]) {
    const review = submitAvailable(session, action)
    assert.equal(review.outcome, "applied", action + " " + review.refusalReason)
  }
  const second = submitAvailable(session, "closure")
  assert.equal(second.outcome, "refused")
  assert.notEqual(second.fictionalAt, refused.fictionalAt)
  const kept = journal(session).events.filter((event) => event.eventId === refusedEvent.eventId)[0]
  assert.equal(JSON.stringify(kept), JSON.stringify(refusedEvent))
  assert.equal(readSavedReport(session.dir, session.id, refusedReport.reportId).content, refusedReport.content)
  assert.match(readSavedReport(session.dir, session.id, refusedReport.reportId).content, /refused closure/)
})

test("supported, partial, and unsuccessful restorations stay distinct from standing", () => {
  const supported = openWorkspace("ecpd-full")
  advance(supported, "standing_determination")
  const finalReport = generate(supported, "final", FINAL)
  assert.equal(finalReport.status, "simulated")
  assert.match(finalReport.content, /Simulated closure: recorded as fiction/)
  assert.match(finalReport.content, /Production closure: unresolved/)
  assert.doesNotMatch(finalReport.content, /applied standing_determination/)
  const standing = submitAvailable(supported, "standing_determination")
  assert.equal(standing.outcome, "applied", standing.refusalReason)
  assert.equal(readSavedReport(supported.dir, supported.id, finalReport.reportId).content, finalReport.content)
  assert.equal(viewOf(supported).state.lifecycle.standing, "completed")

  const partial = openWorkspace("ecpd-restored")
  advance(partial)
  const partialReport = generate(partial, "final", FINAL)
  assert.equal(partialReport.status, "draft")
  assert.match(partialReport.content, /DRAFT/)
  assert.match(partialReport.content, /does not record a completed escalation/)

  const unsuccessful = openWorkspace("ecpd")
  advance(unsuccessful)
  const blocked = generate(unsuccessful, "final", FINAL)
  assert.equal(blocked.status, "draft")
  assert.match(blocked.content, /DRAFT/)
  assert.match(blocked.content, /Closure is not complete/)
  assert.doesNotMatch(blocked.content, /Simulated closure: recorded as fiction/)
  assert.equal(viewOf(unsuccessful).state.stoppingPoint, viewOf(unsuccessful).state.stoppingPoint)
  const stopping = previewActivities(unsuccessful.dir, unsuccessful.id).state.stoppingPoint
  assert.match(stopping, /closure_blocked/)
})

test("agency history counts cited source records once and leaves the actual total unknown", () => {
  const session = openWorkspace("ecpd-full")
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const first = saveNewSnapshot(session.dir, path.join(root, "fixtures", "ecpd-full"))
  const second = saveNewSnapshot(session.dir, path.join(root, "fixtures", "ecpd-full"))
  assert.equal(first.ok, true, first.errors.join(";"))
  assert.equal(second.ok, true, second.errors.join(";"))
  const quiet = createWorkspace(session.dir, "ecpd")
  assert.equal(quiet.ok, true, quiet.errors.join(";"))
  const report = generate(session, "agency_history", PROGRESS)
  assert.match(report.content, /Verified formal source records: EC-2025-03, EC-2025-11\. Count: 2\./)
  assert.match(report.content, /Source records whose coverage is not cited: 0\./)
  assert.match(report.content, /Actual total: unknown/)
  assert.match(report.content, new RegExp(first.workspaceId))
  assert.match(report.content, new RegExp(second.workspaceId))
  assert.match(report.content, /not added to the source total/)
  assert.match(report.content, new RegExp(quiet.workspaceId))
  const disclosed = agencyHistoryReport({
    agencyId: "ecpd",
    verifiedFormal: ["EC-EXAMPLE"],
    unknownCoverage: 4,
    simulatedFormal: [],
    reopened: [],
    preliminary: [],
    demonstrations: [],
    routineNote: "Routine support is separate.",
  })
  assert.match(disclosed, /Count: 1/)
  assert.match(disclosed, /coverage is not cited: 4/)
  assert.match(disclosed, /Actual total: unknown/)
})

test("saved reports survive a new process, stay inside one workspace, and reject duplicates", () => {
  const session = openWorkspace("ecpd")
  const report = generate(session, "executive", INITIAL)
  const hash = crypto.createHash("sha256").update(report.content).digest("hex")
  const reader = spawnSync(process.execPath, ["-e", [
    "const { readSavedReport } = require(" + JSON.stringify(path.join(root, "dist", "workspace.js")) + ")",
    "const crypto = require('crypto')",
    "const result = readSavedReport(" + JSON.stringify(session.dir) + ", " + JSON.stringify(session.id) + ", " + JSON.stringify(report.reportId) + ")",
    "if (!result.ok) process.exit(1)",
    "const hash = crypto.createHash('sha256').update(result.content).digest('hex')",
    "if (hash !== " + JSON.stringify(hash) + ") process.exit(2)",
  ].join("\n")], { cwd: root, encoding: "utf8" })
  assert.equal(reader.status, 0, reader.stderr)
  const other = openWorkspace("ecpd")
  const foreign = readSavedReport(other.dir, other.id, report.reportId)
  assert.equal(foreign.ok, false)
  const duplicate = generateReport(session.dir, session.id, {
    expectedRevision: "rev-1",
    requestId: journal(session).events.filter((event) => event.kind === "saved_report")[0].requestId,
    reportType: "executive",
    cutoff: INITIAL,
  })
  assert.equal(duplicate.idempotent, true)
  assert.equal(duplicate.reportId, report.reportId)
  const count = journal(session).events.filter((event) => event.kind === "saved_report").length
  const conflict = generateReport(session.dir, session.id, {
    expectedRevision: "rev-1",
    requestId: req(),
    reportType: "executive",
    cutoff: INITIAL,
  })
  assert.match(conflict.errors.join(" "), /revision conflict/)
  assert.equal(journal(session).events.filter((event) => event.kind === "saved_report").length, count)
  const reused = generateReport(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: journal(session).events.filter((event) => event.kind === "decision_recorded")[0].requestId,
    reportType: "progress",
    cutoff: PROGRESS,
  })
  assert.match(reused.errors.join(" "), /request id was already used/)
})

test("report export stays on the report id and a P6 journal can roll back without losing the preserved copy", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p6-http-"))
  const session = openWorkspace("ecpd", dir)
  const report = generate(session, "concerns", PROGRESS)
  assert.match(report.content, /Concerns at /)
  assert.equal(journal(session).schema, "sentinel.workspace.v0.2.p6")
  assert.equal(fs.existsSync(path.join(dir, session.id, "workspace.before-p6.json")), true)
  const server = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: "0", SENTINEL_WORKSPACES: dir },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const port = await new Promise((resolve, reject) => {
    let text = ""
    const timer = setTimeout(() => reject(new Error(text)), 8000)
    server.stdout.on("data", (buf) => {
      text += buf.toString()
      const match = text.match(/listening http:\/\/127\.0\.0\.1:(\d+)\//)
      if (match) {
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    })
  })
  const ask = (urlPath) => new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: urlPath, method: "GET" }, (response) => {
      const chunks = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    request.on("error", reject)
    request.end()
  })
  try {
    const exported = await ask("/api/report/export?workspaceId=" + session.id + "&reportId=" + report.reportId)
    assert.equal(exported.status, 200)
    assert.equal(exported.body, report.content)
    assert.match(exported.headers["content-disposition"], new RegExp(report.reportId + "\\.md"))
    const escaped = await ask("/api/report/export?workspaceId=" + session.id + "&reportId=..%2Fworkspace.json")
    assert.equal(escaped.status, 404)
    const crossed = await ask("/api/report/export?workspaceId=" + session.id + "&reportId=rpt-0099")
    assert.equal(crossed.status, 404)
  } finally {
    server.kill()
  }
  const rolled = rollbackToP5(dir, session.id)
  assert.equal(rolled.ok, true, rolled.errors.join(";"))
  assert.equal(journal(session).schema === "sentinel.workspace.v0.2.p6", false)
  assert.equal(fs.existsSync(path.join(dir, session.id, "workspace.p6.json")), true)
  const preserved = fs.readFileSync(path.join(dir, session.id, "workspace.p6.json"))
  const again = rollbackToP5(dir, session.id)
  assert.equal(again.ok, false)
  assert.equal(fs.readFileSync(path.join(dir, session.id, "workspace.p6.json")).equals(preserved), true)
  const recovered = recoverPreservedP6(dir, session.id)
  assert.equal(recovered.ok, true, recovered.errors.join(";"))
  assert.equal(readSavedReport(dir, session.id, report.reportId).content, report.content)
})
