const assert = require("assert")
const { spawnSync } = require("child_process")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { test } = require("node:test")
const { appendLaterEvidence, configureSources, createWorkspace, previewActivities, recoverPreservedP5, rollbackToP3, submitAct, submitDesk } = require("../dist/workspace.js")

const root = path.resolve(__dirname, "..")
let requestCount = 0

function req() {
  requestCount += 1
  return "req-" + requestCount.toString(16).padStart(16, "0")
}

function openWorkspace(dataset) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p5r-"))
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

function concern(session, id) {
  const view = viewOf(session)
  return (view.state.concerns || []).filter((item) => item.id === id)[0]
}

function journal(session) {
  return JSON.parse(fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8"))
}

test("P5-R01 later evidence changes a supported concern and leaves the refused closure in place", () => {
  const session = openWorkspace("ecpd-restored")
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const refused = submitAvailable(session, "closure")
  assert.equal(refused.outcome, "refused")
  assert.equal(refused.fictionalAt, "2026-11-20T17:00:00-05:00")
  const before = journal(session)
  const refusedEvent = before.events.filter((event) => event.kind === "decision_recorded" && event.action === "closure")[0]
  const beforeReport = before.events.filter((event) => event.kind === "report_snapshot").pop()
  for (const action of ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"]) {
    const review = submitAvailable(session, action)
    assert.equal(review.outcome, "applied", action + " " + review.refusalReason)
  }
  const preview = viewOf(session)
  const task = preview.desk.tasks.filter((item) => item.evidenceIds.length)[0]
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
  assert.equal(concern(session, "SF-ECPD-02").disposition, "outstanding")
  assert.equal(concern(session, "SF-ECPD-03").disposition, "outstanding")
  const appended = appendLaterEvidence(session.dir, session.id, session.revision, req())
  assert.equal(appended.ok, true, appended.errors.join(";"))
  session.revision = appended.revision
  const afterAppend = journal(session)
  assert.deepEqual(afterAppend.events.filter((event) => event.eventId === beforeReport.eventId)[0], beforeReport)
  assert.deepEqual(afterAppend.events.filter((event) => event.eventId === refusedEvent.eventId)[0], refusedEvent)
  assert.equal(concern(session, "SF-ECPD-02").disposition, "outstanding")
  const again = submitAvailable(session, "closure")
  assert.equal(again.outcome, "refused")
  assert.equal(again.fictionalAt, "2026-11-24T17:00:00-05:00")
  assert.equal(concern(session, "SF-ECPD-02").disposition, "mitigated")
  assert.equal(concern(session, "SF-ECPD-03").disposition, "outstanding")
  const view = viewOf(session)
  assert.equal(view.state.closure.decision, "blocked")
  assert.notEqual(view.state.operationalAssessment, "supported")
  assert.equal(view.state.lifecycle.standing, "blocked")
  assert.equal(view.decisions.some((item) => item.action === "standing_determination"), false)
  const finalJournal = journal(session)
  assert.deepEqual(finalJournal.events.filter((event) => event.eventId === refusedEvent.eventId)[0], refusedEvent)
  assert.deepEqual(finalJournal.events.filter((event) => event.eventId === beforeReport.eventId)[0], beforeReport)
  assert.equal(finalJournal.events.filter((event) => event.kind === "source_snapshot").pop().files["clock.json"].finalReportAsOf, "2026-11-24T17:00:00-05:00")
  assert.equal(view.desk.tasks.filter((item) => item.id === task.id)[0].status, "completed")
})

test("P5-R02 urgent handoff acceptance is unavailable when its reporting window is full", () => {
  const session = openWorkspace("ecpd-full")
  const beforeFormal = viewOf(session)
  const openHandoff = beforeFormal.activities.filter((item) => item.action === "urgent_handoff_acceptance")[0]
  assert.equal(openHandoff.available, true)
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const view = viewOf(session)
  const handoff = view.activities.filter((item) => item.action === "urgent_handoff_acceptance")[0]
  assert.equal(handoff.available, false)
  assert.match(handoff.reason, /Urgent handoff generation is unchanged/)
  assert.match(handoff.reason, /fictional reporting window is full/)
  assert.equal(view.handoffGenerated, true)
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
  assert.equal(stored.events.filter((event) => event.kind === "source_snapshot").pop().files["clock.json"].initialAssessmentAsOf, "2026-11-02T11:20:00-05:00")
  const reports = stored.events.filter((event) => event.kind === "report_snapshot").pop().files
  assert.match(reports["urgent-handoff.md"], /uses only conversation/)
})

test("P5-R03 rollback preserves the latest P5 journal before restoring the P3 snapshot", () => {
  const session = openWorkspace("ecpd")
  const first = submitDesk(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: req(),
    command: "note",
    actorRole: "technical_support",
    targetType: "workspace",
    targetId: session.id,
    text: "First operational note.",
    evidenceIds: [],
    status: "",
    dueAt: null,
  })
  assert.equal(first.ok, true, first.errors.join(";"))
  session.revision = first.revision
  const formal = submitAvailable(session, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  const second = submitDesk(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: req(),
    command: "note",
    actorRole: "technical_support",
    targetType: "workspace",
    targetId: session.id,
    text: "Second operational note.",
    evidenceIds: [],
    status: "",
    dueAt: null,
  })
  assert.equal(second.ok, true, second.errors.join(";"))
  const folder = path.join(session.dir, session.id)
  const rolled = rollbackToP3(session.dir, session.id)
  assert.equal(rolled.ok, true, rolled.errors.join(";"))
  const restored = journal(session)
  assert.equal(restored.schema, "sentinel.workspace.v0.2.p3")
  assert.equal(restored.events.some((event) => event.kind === "desk_recorded"), false)
  assert.equal(restored.events.some((event) => event.action === "formal_escalation_approval"), false)
  const preservedBytes = fs.readFileSync(path.join(folder, "workspace.p5.json"), "utf8")
  const preserved = JSON.parse(preservedBytes)
  assert.equal(preserved.schema, "sentinel.workspace.v0.2.p5")
  assert.equal(preserved.events.filter((event) => event.kind === "desk_recorded").length, 2)
  assert.equal(preserved.events.some((event) => event.action === "formal_escalation_approval"), true)
  const again = rollbackToP3(session.dir, session.id)
  assert.equal(again.ok, false)
  assert.match(again.errors.join(" "), /not the P5 workspace/)
  assert.equal(fs.readFileSync(path.join(folder, "workspace.p5.json"), "utf8"), preservedBytes)
  const recovered = recoverPreservedP5(session.dir, session.id)
  assert.equal(recovered.ok, true, recovered.errors.join(";"))
  const back = journal(session)
  assert.equal(back.schema, "sentinel.workspace.v0.2.p5")
  assert.equal(back.events.filter((event) => event.kind === "desk_recorded").length, 2)
  assert.equal(back.events.some((event) => event.action === "formal_escalation_approval" && event.outcome === "applied"), true)
  assert.equal(fs.existsSync(path.join(folder, "workspace.p3.json")), true)
  const cli = spawnSync(process.execPath, [path.join(root, "dist", "cli.js"), "--out", path.join(session.dir, "rollback-out"), "--workspace-root", session.dir, "--workspace", session.id, "--rollback-p3"], { cwd: root, encoding: "utf8" })
  assert.equal(cli.status, 0, cli.stderr)
  assert.equal(journal(session).schema, "sentinel.workspace.v0.2.p3")
  const recoverCli = spawnSync(process.execPath, [path.join(root, "dist", "cli.js"), "--out", path.join(session.dir, "recover-out"), "--workspace-root", session.dir, "--workspace", session.id, "--recover-p5"], { cwd: root, encoding: "utf8" })
  assert.equal(recoverCli.status, 0, recoverCli.stderr)
  assert.equal(journal(session).events.filter((event) => event.command === "note").length, 2)
})
