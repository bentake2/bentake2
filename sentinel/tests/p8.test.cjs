const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { test } = require("node:test")
const {
  appendLaterEvidence,
  configureSources,
  createWorkspace,
  generateReport,
  previewActivities,
  readSavedReport,
  resumeWorkspace,
  submitAct,
  submitDesk,
} = require("../dist/workspace.js")

const root = path.resolve(__dirname, "..")
let requestCount = 0

function req() {
  requestCount += 1
  return "req-" + requestCount.toString(16).padStart(16, "0")
}

function journal(session) {
  return JSON.parse(fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8"))
}

function openWorkspace(dataset) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p8-"))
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

function concern(session, id, field) {
  const rows = viewOf(session).state[field] || []
  return rows.filter((item) => item.id === id)[0]
}

test("P8-R01 later evidence updates the latest assessment and leaves the recorded closure assessment in place", () => {
  const session = openWorkspace("ecpd-restored")
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const refused = submitAvailable(session, "closure")
  assert.equal(refused.outcome, "refused")
  assert.equal(refused.fictionalAt, "2026-11-20T17:00:00-05:00")
  const appended = appendLaterEvidence(session.dir, session.id, session.revision, req())
  assert.equal(appended.ok, true, appended.errors.join(";"))
  session.revision = appended.revision
  const view = viewOf(session)
  assert.equal(view.state.concerns.filter((row) => row.id === "SF-ECPD-02")[0].disposition, "outstanding")
  assert.equal(view.state.latestConcerns.filter((row) => row.id === "SF-ECPD-02")[0].disposition, "mitigated")
  assert.notEqual(view.state.latestOperationalAssessment, "supported")
  assert.equal(view.state.closure.decision, "blocked")
  assert.equal(view.state.assessmentAsOf, "2026-11-20T17:00:00-05:00")
  assert.equal(view.state.latestAsOf, "2026-11-24T17:00:00-05:00")
  assert.equal(view.state.readinessAsOf, "2026-11-20T17:00:00-05:00")
  assert.equal(view.state.initialAsOf, "2026-11-02T11:20:00-05:00")
  assert.equal(view.state.recordedClosureAt, "2026-11-20T17:00:00-05:00")
})

test("P8-R02 evolving evidence starts unsupported, keeps the refusal, and closes only after later evidence", () => {
  const session = openWorkspace("ecpd-evolving")
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const refused = submitAvailable(session, "closure")
  assert.equal(refused.outcome, "refused", refused.refusalReason)
  const refusedEvent = journal(session).events.filter((event) => event.kind === "decision_recorded" && event.action === "closure")[0]
  const view = viewOf(session)
  const task = view.desk.tasks.filter((item) => item.evidenceIds.length)[0]
  const completed = submitDesk(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: req(),
    command: "task_status",
    actorRole: "technical_support",
    targetType: "action",
    targetId: task.id,
    text: "",
    evidenceIds: [],
    status: "completed",
    dueAt: null,
  })
  assert.equal(completed.ok, true, completed.errors.join(";"))
  session.revision = completed.revision
  const afterTask = viewOf(session)
  assert.notEqual(afterTask.state.latestOperationalAssessment, "supported")
  assert.equal(afterTask.state.closure.decision, "blocked")
  const appended = appendLaterEvidence(session.dir, session.id, session.revision, req())
  assert.equal(appended.ok, true, appended.errors.join(";"))
  session.revision = appended.revision
  assert.equal(concern(session, "SF-ECPD-01", "concerns").disposition, "outstanding")
  assert.equal(concern(session, "SF-ECPD-01", "latestConcerns").disposition, "mitigated")
  for (let step = 0; step < 80; step += 1) {
    const current = viewOf(session)
    const activity = current.activities.filter((item) => item.available && item.action !== "closure" && item.action !== "standing_determination" && item.targets.length)[0]
    if (!activity) break
    const recorded = submitAvailable(session, activity.action)
    assert.equal(recorded.outcome, "applied", activity.action + " " + recorded.refusalReason)
  }
  const closed = submitAvailable(session, "closure")
  assert.equal(closed.outcome, "applied", closed.refusalReason + " " + JSON.stringify(viewOf(session).state.closure.blockers))
  const standing = submitAvailable(session, "standing_determination")
  assert.equal(standing.outcome, "applied", standing.refusalReason)
  const finalView = viewOf(session)
  assert.equal(finalView.state.operationalAssessment, "supported")
  assert.equal(finalView.state.latestOperationalAssessment, "supported")
  assert.equal(finalView.state.closure.decision, "applied")
  assert.equal(finalView.state.lifecycle.standing, "completed")
  const stored = journal(session)
  assert.deepEqual(stored.events.filter((event) => event.eventId === refusedEvent.eventId)[0], refusedEvent)
  assert.equal(stored.events.filter((event) => event.kind === "decision_recorded" && event.action === "closure" && event.outcome === "refused").length, 1)
  assert.equal(stored.events.filter((event) => event.kind === "decision_recorded" && event.action === "standing_determination" && event.outcome === "applied").length, 1)
  assert.equal(finalView.desk.tasks.filter((item) => item.id === task.id)[0].status, "completed")
})

test("P8-R03 repeated fictional times stay ordered and historical decisions keep their timestamps", () => {
  const session = openWorkspace("ecpd-evolving")
  submitAvailable(session, "formal_escalation_approval")
  const refused = submitAvailable(session, "closure")
  const before = journal(session).events.filter((event) => event.kind === "decision_recorded").map((event) => ({ eventId: event.eventId, at: event.at, action: event.action }))
  const view = viewOf(session)
  const task = view.desk.tasks[0]
  const stamps = []
  for (let step = 0; step < 12; step += 1) {
    const noted = submitDesk(session.dir, session.id, {
      expectedRevision: session.revision,
      requestId: req(),
      command: "note",
      actorRole: "technical_support",
      targetType: "action",
      targetId: task.id,
      text: "Repeated fictional note " + String(step),
      evidenceIds: [],
      status: "recorded",
      dueAt: null,
    })
    assert.equal(noted.ok, true, noted.errors.join(";"))
    session.revision = noted.revision
    stamps.push(noted.fictionalAt)
  }
  for (let index = 1; index < stamps.length; index += 1) {
    assert.ok(Date.parse(stamps[index]) > Date.parse(stamps[index - 1]), stamps.join(" "))
  }
  const after = journal(session).events.filter((event) => event.kind === "decision_recorded")
  for (const earlier of before) {
    assert.equal(after.filter((event) => event.eventId === earlier.eventId)[0].at, earlier.at)
  }
  assert.equal(after.filter((event) => event.action === "closure")[0].at, refused.fictionalAt)
})

test("P8-R04 an earlier cutoff omits later evidence and a saved report stays immutable", () => {
  const session = openWorkspace("ecpd-evolving")
  submitAvailable(session, "formal_escalation_approval")
  const appended = appendLaterEvidence(session.dir, session.id, session.revision, req())
  assert.equal(appended.ok, true, appended.errors.join(";"))
  session.revision = appended.revision
  const view = viewOf(session)
  const task = view.desk.tasks[0]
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
    cutoff: "2026-11-06T17:00:00-05:00",
  })
  assert.equal(early.ok, true, early.errors.join(";"))
  assert.equal(early.sourceRevision, session.revision)
  session.revision = early.revision
  assert.match(early.content, /Selected cutoff: 2026-11-06T17:00:00-05:00/)
  assert.match(early.content, /Engine window: progressReportAsOf/)
  assert.match(early.content, /Policy sentinel\.policy\.v0\.1/)
  assert.match(early.content, /Source snapshot: evt-/)
  assert.match(early.content, /Proposer /)
  assert.match(early.content, /Workspace revision and generation time stay on the saved report/)
  assert.match(early.generatedAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.doesNotMatch(early.content, /tag-validated-sf-ecpd-01/)
  assert.doesNotMatch(early.content, /operator note stays visible later/)
  assert.doesNotMatch(early.content, /employee score|health index/)
  const later = generateReport(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: req(),
    reportType: "final",
    cutoff: "2026-11-24T17:00:00-05:00",
  })
  assert.equal(later.ok, true, later.errors.join(";"))
  session.revision = later.revision
  assert.match(later.content, /Engine window: finalReportAsOf/)
  assert.match(later.content, /tag-validated-sf-ecpd-01/)
  assert.match(later.content, /operator note stays visible later/)
  assert.equal(readSavedReport(session.dir, session.id, early.reportId).content, early.content)
  const opened = resumeWorkspace(session.dir, session.id, path.join(session.dir, "open-report"), "open-report", false)
  assert.equal(opened.ok, true, opened.errors.join(";"))
  assert.equal(readSavedReport(session.dir, session.id, early.reportId).content, early.content)
  assert.equal(readSavedReport(session.dir, session.id, later.reportId).content, later.content)
  assert.doesNotMatch(readSavedReport(session.dir, session.id, early.reportId).content, /tag-validated-sf-ecpd-01/)
})

test("P8-R05 opening a workspace does not record a decision or change the revision", () => {
  const session = openWorkspace("ecpd")
  const other = createWorkspace(session.dir, "npfa")
  assert.equal(other.ok, true, other.errors.join(";"))
  const before = fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8")
  const first = resumeWorkspace(session.dir, session.id, path.join(session.dir, "open-1"), "open-1", false)
  const second = resumeWorkspace(session.dir, session.id, path.join(session.dir, "open-2"), "open-2", false)
  assert.equal(first.ok, true, first.errors.join(";"))
  assert.equal(second.ok, true, second.errors.join(";"))
  assert.equal(first.resumed, false)
  assert.equal(fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8"), before)
  assert.equal(fs.existsSync(path.join(session.dir, other.workspaceId, "workspace.json")), true)
  const explicit = resumeWorkspace(session.dir, session.id, path.join(session.dir, "explicit"), "explicit-resume")
  assert.equal(explicit.ok, true, explicit.errors.join(";"))
  assert.equal(explicit.resumed, true)
  const events = journal(session).events
  assert.equal(events[events.length - 1].kind, "resume_recorded")
  assert.equal(events.filter((event) => event.kind === "resume_recorded").length, 1)
})
