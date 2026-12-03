const assert = require("assert")
const { spawn, spawnSync } = require("child_process")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { test } = require("node:test")
const { addSeconds, allocateFictionalTime } = require("../dist/lifecycle.js")
const {
  appendLaterEvidence,
  configureSources,
  createWorkspace,
  generateReport,
  previewActivities,
  readSavedReport,
  submitAct,
  submitDesk,
} = require("../dist/workspace.js")

const root = path.resolve(__dirname, "..")
const clock = JSON.parse(fs.readFileSync(path.join(root, "fixtures", "ecpd-full", "clock.json"), "utf8"))
let requestCount = 0

function req() {
  requestCount += 1
  return "req-" + requestCount.toString(16).padStart(16, "0")
}

function decision(action, at, outcome, replay) {
  return {
    action,
    actId: "act-" + at.replace(/[^0-9]/g, "").slice(-8),
    at,
    outcome,
    replay,
    targetType: "qualification",
    targetId: null,
  }
}

function journal(session) {
  return JSON.parse(fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8"))
}

function openWorkspace(dataset) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p8f-"))
  const created = createWorkspace(dir, "ecpd")
  assert.equal(created.ok, true, created.errors.join(";"))
  const session = { dir, id: created.workspaceId, revision: created.revision }
  const configured = configureSources(dir, session.id, dataset, session.revision, req())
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

function clockOf(session) {
  const snapshot = journal(session).events.filter((event) => event.kind === "source_snapshot").pop()
  return snapshot.files["clock.json"]
}

test("P8-F03 repeated closure attempts keep the first timestamp and the next attempt stays available", () => {
  const session = openWorkspace("ecpd")
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const first = submitAvailable(session, "closure")
  assert.equal(first.outcome, "refused")
  assert.equal(first.fictionalAt, clock.closureAssessmentAsOf)
  const stillOpen = viewOf(session).activities.filter((item) => item.action === "closure")[0]
  assert.equal(stillOpen.available, true)
  assert.equal(viewOf(session).activities.some((item) => item.action === "standing_determination"), false)
  const second = submitAvailable(session, "closure")
  assert.equal(second.outcome, "refused")
  assert.ok(Date.parse(second.fictionalAt) > Date.parse(first.fictionalAt))
  const stored = journal(session).events.filter((event) => event.kind === "decision_recorded" && event.action === "closure")
  assert.equal(stored[0].at, first.fictionalAt)
  assert.equal(stored[1].at, second.fictionalAt)
  assert.equal(stored[0].at, clock.closureAssessmentAsOf)
  const face = clockOf(session)
  assert.equal(face.closureAssessmentAsOf, clock.closureAssessmentAsOf)
  assert.equal(face.finalReportAsOf, clock.finalReportAsOf)
  assert.equal(face.standingAsOf, clock.standingAsOf)
  assert.equal(viewOf(session).activities.filter((item) => item.action === "closure")[0].available, true)
})

test("P8-F03 the fictional clock exhausts without moving an earlier decision", () => {
  const early = decision("closure", clock.closureAssessmentAsOf, "refused", false)
  const beforeEnd = decision("closure", addSeconds(clock.finalReportAsOf, -3), "refused", false)
  const lastLegal = allocateFictionalTime("closure", clock, [early, beforeEnd], clock.initialAssessmentAsOf)
  assert.equal(lastLegal, addSeconds(clock.finalReportAsOf, -2))
  assert.equal(early.at, clock.closureAssessmentAsOf)
  const packed = decision("closure", lastLegal, "refused", false)
  assert.throws(
    () => allocateFictionalTime("closure", clock, [early, packed], clock.initialAssessmentAsOf),
    /fictional clock has no room in this reporting window/,
  )
  assert.equal(early.at, clock.closureAssessmentAsOf)
  assert.equal(packed.at, lastLegal)
  const reviews = ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].map((action, index) => (
    decision(action, addSeconds(clock.closureAssessmentAsOf, index + 1), "applied", true)
  ))
  const applied = allocateFictionalTime("closure", clock, reviews, clock.finalReportAsOf)
  assert.equal(applied, clock.finalReportAsOf)
  assert.throws(
    () => allocateFictionalTime("closure", clock, reviews.concat([decision("closure", clock.finalReportAsOf, "applied", true)]), clock.finalReportAsOf),
    /fictional clock has no room in this reporting window/,
  )
  const standing = allocateFictionalTime("standing_determination", clock, [decision("closure", clock.standingAsOf, "applied", true)], clock.finalReportAsOf)
  assert.equal(standing, clock.standingAsOf)
  assert.throws(
    () => allocateFictionalTime("standing_determination", clock, [decision("closure", addSeconds(clock.standingAsOf, 1), "applied", true)], clock.finalReportAsOf),
    /fictional clock has no room in this reporting window/,
  )
})

test("P8-F03 activity availability matches a direct request when the handoff window is full", () => {
  const session = openWorkspace("ecpd-full")
  const before = viewOf(session).activities.filter((item) => item.action === "urgent_handoff_acceptance")[0]
  assert.equal(before.available, true)
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const view = viewOf(session)
  const handoff = view.activities.filter((item) => item.action === "urgent_handoff_acceptance")[0]
  assert.equal(handoff.available, false)
  assert.match(handoff.reason, /fictional reporting window is full/)
  const closure = view.activities.filter((item) => item.action === "closure")[0]
  assert.equal(closure.available, true)
  const direct = submitAct(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: req(),
    action: "urgent_handoff_acceptance",
    actorRole: handoff.roles[0],
    evidenceIds: handoff.targets[0].evidenceIds.slice(),
    targetType: handoff.targets[0].targetType,
    targetId: handoff.targets[0].id,
  })
  assert.equal(direct.ok, false)
  assert.match(direct.errors.join(" "), /fictional clock has no room in this reporting window/)
  const stored = journal(session)
  assert.equal(stored.events.some((event) => event.action === "urgent_handoff_acceptance"), false)
  assert.equal(clockOf(session).initialAssessmentAsOf, clock.initialAssessmentAsOf)
  assert.equal(stored.events.filter((event) => event.kind === "decision_recorded" && event.action === "formal_escalation_approval")[0].at, formal.fictionalAt)
})

test("P8-F03 later reconsideration leaves the refused closure time in place", () => {
  const session = openWorkspace("ecpd-evolving")
  submitAvailable(session, "formal_escalation_approval")
  const refused = submitAvailable(session, "closure")
  assert.equal(refused.outcome, "refused")
  const refusedAt = refused.fictionalAt
  const appended = appendLaterEvidence(session.dir, session.id, session.revision, req())
  assert.equal(appended.ok, true, appended.errors.join(";"))
  session.revision = appended.revision
  const stillRefused = submitAvailable(session, "closure")
  assert.equal(stillRefused.outcome, "refused")
  assert.ok(Date.parse(stillRefused.fictionalAt) > Date.parse(refusedAt))
  for (let step = 0; step < 80; step += 1) {
    const current = viewOf(session)
    const activity = current.activities.filter((item) => item.available && item.action !== "closure" && item.action !== "standing_determination" && item.targets.length)[0]
    if (!activity) break
    const recorded = submitAvailable(session, activity.action)
    assert.equal(recorded.outcome, "applied", activity.action + " " + recorded.refusalReason)
  }
  const closed = submitAvailable(session, "closure")
  assert.equal(closed.outcome, "applied", closed.refusalReason)
  const standing = submitAvailable(session, "standing_determination")
  assert.equal(standing.outcome, "applied", standing.refusalReason)
  assert.equal(standing.fictionalAt, clock.standingAsOf)
  assert.notEqual(closed.fictionalAt, standing.fictionalAt)
  const events = journal(session).events.filter((event) => event.kind === "decision_recorded")
  assert.equal(events.filter((event) => event.action === "closure" && event.outcome === "refused")[0].at, refusedAt)
  assert.notEqual(events.filter((event) => event.action === "closure" && event.outcome === "applied")[0].eventId, events.filter((event) => event.action === "standing_determination")[0].eventId)
  const after = viewOf(session)
  assert.equal(after.activities.some((item) => item.action === "closure" && item.available), false)
  assert.equal(after.activities.some((item) => item.action === "standing_determination" && item.available), false)
  assert.equal(clockOf(session).finalReportAsOf, clock.finalReportAsOf)
})

test("P8-F03 desk notes stay one minute apart from the progress cutoff", () => {
  const session = openWorkspace("ecpd")
  const view = viewOf(session)
  const task = view.desk.tasks[0]
  const stamps = []
  for (let step = 0; step < 2; step += 1) {
    const noted = submitDesk(session.dir, session.id, {
      expectedRevision: session.revision,
      requestId: req(),
      command: "note",
      actorRole: "technical_support",
      targetType: "action",
      targetId: task.id,
      text: "Clock note " + String(step),
      evidenceIds: [],
      status: "recorded",
      dueAt: null,
    })
    assert.equal(noted.ok, true, noted.errors.join(";"))
    session.revision = noted.revision
    stamps.push(noted.fictionalAt)
  }
  assert.equal(stamps[0], addSeconds(clock.progressReportAsOf, 60))
  assert.equal(stamps[1], addSeconds(clock.progressReportAsOf, 120))
  assert.ok(Date.parse(stamps[1]) < Date.parse(clock.finalReportAsOf))
  const decisions = journal(session).events.filter((event) => event.kind === "decision_recorded")
  assert.equal(decisions[0].at, clock.activatedAt)
})

test("P8-F04 local export, CLI, and browser report bytes match across a restart", async () => {
  const session = openWorkspace("ecpd-evolving")
  submitAvailable(session, "formal_escalation_approval")
  const appended = appendLaterEvidence(session.dir, session.id, session.revision, req())
  assert.equal(appended.ok, true, appended.errors.join(";"))
  session.revision = appended.revision
  const task = viewOf(session).desk.tasks[0]
  const noted = submitDesk(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: req(),
    command: "note",
    actorRole: "technical_support",
    targetType: "action",
    targetId: task.id,
    text: "operator note stays visible later",
    evidenceIds: [],
    status: "recorded",
    dueAt: null,
  })
  assert.equal(noted.ok, true, noted.errors.join(";"))
  session.revision = noted.revision
  const early = generateReport(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: req(),
    reportType: "progress",
    cutoff: clock.progressReportAsOf,
  })
  assert.equal(early.ok, true, early.errors.join(";"))
  session.revision = early.revision
  const earlyEvidence = early.content.split("\n").filter((line) => line.startsWith("Evidence available at the selected cutoff:"))[0]
  assert.ok(earlyEvidence)
  assert.doesNotMatch(earlyEvidence, /tag-validated-sf-ecpd-01/)
  const exportDir = path.join(session.dir, "export")
  const cli = spawnSync(process.execPath, [
    path.join(root, "dist", "cli.js"),
    "--out", exportDir,
    "--workspace-root", session.dir,
    "--workspace", session.id,
    "--report-type", "progress",
    "--report-revision", session.revision,
    "--report-request", req(),
    "--report-cutoff", clock.progressReportAsOf,
  ], { cwd: root, encoding: "utf8" })
  assert.equal(cli.status, 0, cli.stderr)
  const cliBody = JSON.parse(cli.stdout)
  assert.equal(cliBody.content, early.content)
  assert.equal(fs.readFileSync(path.join(exportDir, cliBody.reportId + ".md"), "utf8"), cliBody.content)
  session.revision = cliBody.revision

  const child = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: "0", SENTINEL_WORKSPACES: session.dir },
    stdio: ["ignore", "pipe", "pipe"],
  })
  try {
  const port = await new Promise((resolve, reject) => {
    let text = ""
    const timer = setTimeout(() => reject(new Error(text)), 8000)
    child.stdout.on("data", (buf) => {
      text += buf.toString()
      const match = text.match(/listening http:\/\/127\.0\.0\.1:(\d+)\//)
      if (match) {
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    })
    child.stderr.on("data", (buf) => { text += buf.toString() })
  })
  function request(method, urlPath, body, headers) {
    return new Promise((resolve, reject) => {
      const reqCall = http.request({ hostname: "127.0.0.1", port, method, path: urlPath, headers: headers || {} }, (res) => {
        const chunks = []
        res.on("data", (chunk) => chunks.push(chunk))
        res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }))
      })
      reqCall.on("error", reject)
      if (body) reqCall.write(body)
      reqCall.end()
    })
  }
  const token = JSON.parse((await request("GET", "/api/workspaces")).body).csrfToken
  const posted = await request("POST", "/api/report", JSON.stringify({
    workspaceId: session.id,
    expectedRevision: session.revision,
    requestId: req(),
    reportType: "final",
    cutoff: clock.finalReportAsOf,
  }), {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:" + port,
    "X-Sentinel-CSRF": token,
  })
  assert.equal(posted.status, 200, posted.body)
  const browser = JSON.parse(posted.body)
  const downloaded = await request("GET", "/api/report/export?workspaceId=" + session.id + "&reportId=" + browser.reportId)
  assert.equal(downloaded.status, 200)
  assert.equal(downloaded.body, browser.content)
  const reader = spawnSync(process.execPath, [
    "-e",
    "const { readSavedReport } = require('./dist/workspace.js'); const opened = readSavedReport(process.argv[1], process.argv[2], process.argv[3]); if (!opened.ok) { process.stderr.write(opened.errors.join('\\n')); process.exit(1) } process.stdout.write(opened.content)",
    session.dir,
    session.id,
    early.reportId,
  ], { cwd: root, encoding: "utf8" })
  assert.equal(reader.status, 0, reader.stderr)
  assert.equal(reader.stdout, early.content)
  const laterReader = spawnSync(process.execPath, [
    "-e",
    "const { readSavedReport } = require('./dist/workspace.js'); const opened = readSavedReport(process.argv[1], process.argv[2], process.argv[3]); if (!opened.ok) { process.stderr.write(opened.errors.join('\\n')); process.exit(1) } process.stdout.write(opened.content)",
    session.dir,
    session.id,
    browser.reportId,
  ], { cwd: root, encoding: "utf8" })
  assert.equal(laterReader.status, 0, laterReader.stderr)
  assert.equal(laterReader.stdout, browser.content)
  const laterEvidence = browser.content.split("\n").filter((line) => line.startsWith("Evidence available at the selected cutoff:"))[0]
  assert.match(laterEvidence, /tag-validated-sf-ecpd-01/)
  assert.doesNotMatch(reader.stdout, /tag-validated-sf-ecpd-01/)
  assert.match(browser.content, /operator note stays visible later/)
  assert.equal(readSavedReport(session.dir, session.id, early.reportId).content, early.content)
  const authors = []
  const sourceDir = path.join(root, "src")
  for (const name of fs.readdirSync(sourceDir)) {
    if (!name.endsWith(".ts")) continue
    const text = fs.readFileSync(path.join(sourceDir, name), "utf8")
    if (text.includes("function composeSavedReport")) authors.push(name)
  }
  assert.deepEqual(authors, ["narrative.ts"])
  } finally {
    child.kill()
  }
})
