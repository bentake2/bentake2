const assert = require("assert")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { spawn } = require("child_process")
const { test } = require("node:test")
const { configureSources, createWorkspace, previewActivities, resumeWorkspace, submitAct, submitDesk, WORKSPACE_SCHEMA_P5 } = require("../dist/workspace.js")

const root = path.resolve(__dirname, "..")

function openWorkspace(dataset) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p5-"))
  const created = createWorkspace(dir, "ecpd")
  assert.equal(created.ok, true, created.errors.join(";"))
  let revision = created.revision
  const configured = configureSources(dir, created.workspaceId, dataset, revision, "req-" + "a".repeat(16))
  assert.equal(configured.ok, true, configured.errors.join(";"))
  revision = configured.revision
  for (const action of ["manual_activation", "identity_confirmation"]) {
    const preview = previewActivities(dir, created.workspaceId)
    const activity = preview.activities.filter((item) => item.action === action && item.available)[0]
    const recorded = submitAct(dir, created.workspaceId, {
      expectedRevision: revision,
      requestId: "req-" + (action === "manual_activation" ? "b" : "c").repeat(16),
      action,
      actorRole: activity.roles[0],
      evidenceIds: activity.targets[0].evidenceIds,
      targetType: activity.targets[0].targetType,
      targetId: activity.targets[0].id,
    })
    assert.equal(recorded.outcome, "applied", action + " " + recorded.refusalReason)
    revision = recorded.revision
  }
  return { dir, id: created.workspaceId, revision }
}

function desk(session, fields, request) {
  return submitDesk(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: request,
    command: fields.command,
    actorRole: fields.actorRole || "technical_support",
    targetType: fields.targetType || "action",
    targetId: fields.targetId,
    text: fields.text || "",
    evidenceIds: fields.evidenceIds || [],
    status: fields.status || "",
    dueAt: fields.dueAt || null,
  })
}

test("P5 operational records stay separate from disposition and closure", () => {
  const session = openWorkspace("ecpd")
  const before = previewActivities(session.dir, session.id)
  const task = before.desk.tasks.filter((item) => item.category === "quick_win" && item.evidenceIds.length)[0]
  assert.ok(task, "a quick win is on the board")
  const concernBefore = JSON.stringify(before.state.concerns)
  const closureBefore = before.state.closure.decision
  const updated = desk(session, { command: "task_status", targetId: task.id, status: "completed" }, "req-" + "d".repeat(16))
  assert.equal(updated.ok, true, updated.errors.join(";"))
  session.revision = updated.revision
  const noted = desk(session, { command: "note", targetId: task.id, text: "Operator saw <img src=x> and did not close it." }, "req-" + "e".repeat(16))
  assert.equal(noted.ok, true, noted.errors.join(";"))
  session.revision = noted.revision
  const blocked = desk(session, { command: "blocker", targetId: task.id, text: "Waiting on a fictional part.", evidenceIds: task.evidenceIds.slice(0, 1) }, "req-" + "f".repeat(16))
  assert.equal(blocked.ok, true, blocked.errors.join(";"))
  session.revision = blocked.revision
  const follow = desk(session, { command: "follow_up", targetType: "responsibility", targetId: task.id, text: "Check the proposal again.", dueAt: "2026-11-20T15:00:00-05:00" }, "req-" + "1".repeat(16))
  assert.equal(follow.ok, true, follow.errors.join(";"))
  session.revision = follow.revision
  const view = previewActivities(session.dir, session.id)
  assert.equal(JSON.stringify(view.state.concerns), concernBefore)
  assert.equal(view.state.closure.decision, closureBefore)
  assert.notEqual(view.state.closure.decision, "applied")
  assert.equal(view.desk.tasks.filter((item) => item.id === task.id)[0].status, "completed")
  assert.equal(view.desk.notes[0].text.includes("<img"), false)
  assert.equal(view.desk.notes[0].source, "operator")
  assert.equal(view.desk.blockers[0].status, "open")
  assert.equal(view.desk.followUps[0].dueAt, "2026-11-20T15:00:00-05:00")
  assert.equal(view.desk.responsibilities.some((item) => item.confirmed), false)
  const addressed = desk(session, { command: "address_blocker", targetType: "blocker", targetId: blocked.deskId, actorRole: "technical_support" }, "req-" + "2".repeat(16))
  assert.equal(addressed.ok, true, addressed.errors.join(";"))
  session.revision = addressed.revision
  const completed = desk(session, { command: "complete_follow_up", targetType: "follow_up", targetId: follow.deskId }, "req-" + "3".repeat(16))
  assert.equal(completed.ok, true, completed.errors.join(";"))
  session.revision = completed.revision
  const after = previewActivities(session.dir, session.id)
  assert.equal(after.desk.blockers[0].status, "addressed")
  assert.equal(after.desk.followUps[0].status, "completed")
  assert.equal(after.state.closure.decision, closureBefore)
  assert.equal(after.desk.contributions.some((item) => item.activity === "note" && item.outcome === "recorded"), true)
  assert.equal(JSON.stringify(after.desk).includes("score"), false)
  const journal = JSON.parse(fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8"))
  assert.equal(journal.schema, WORKSPACE_SCHEMA_P5)
  assert.equal(fs.existsSync(path.join(session.dir, session.id, "workspace.p3.json")), true)
  const again = desk(session, { command: "note", targetId: task.id, text: "ignored" }, "req-" + "e".repeat(16))
  assert.equal(again.idempotent, true)
  assert.equal(again.deskId, noted.deskId)
  const conflict = desk({ ...session, revision: "rev-1" }, { command: "note", targetId: task.id, text: "late" }, "req-" + "4".repeat(16))
  assert.match(conflict.errors.join(" "), /revision conflict/)
  const foreign = desk(session, { command: "note", targetId: "SF-NPFA-01", text: "foreign" }, "req-" + "5".repeat(16))
  assert.match(foreign.errors.join(" "), /not in this workspace/)
  const other = openWorkspace("ecpd-full")
  assert.equal(previewActivities(other.dir, other.id).desk.notes.length, 0)
  resumeWorkspace(session.dir, session.id, path.join(session.dir, "out"), "p5-resume")
  const resumed = previewActivities(session.dir, session.id)
  assert.equal(resumed.desk.notes[0].deskId, noted.deskId)
  assert.equal(resumed.desk.tasks.filter((item) => item.id === task.id)[0].status, "completed")
})

test("P5 browser and CLI show the same operational note", async () => {
  const session = openWorkspace("ecpd-full")
  const preview = previewActivities(session.dir, session.id)
  const task = preview.desk.tasks.filter((item) => item.category === "routine_support")[0] || preview.desk.tasks[0]
  const noted = desk(session, { command: "note", targetId: task.id, text: "Same note in the browser and the CLI." }, "req-" + "9".repeat(16))
  assert.equal(noted.ok, true, noted.errors.join(";"))
  const child = spawn(process.execPath, [path.join(root, "dist", "cli.js"), "--out", path.join(session.dir, "inspect"), "--workspace-root", session.dir, "--workspace", session.id, "--inspect"], { cwd: root })
  let text = ""
  child.stdout.on("data", (chunk) => { text += chunk })
  const code = await new Promise((resolve) => child.on("exit", resolve))
  assert.equal(code, 0, text)
  const inspected = JSON.parse(text)
  const port = 4737
  const server = spawn(process.execPath, ["demo-ui/server.cjs"], { cwd: root, env: { ...process.env, SENTINEL_PORT: String(port), SENTINEL_WORKSPACES: session.dir } })
  await new Promise((resolve) => server.stdout.once("data", resolve))
  try {
    const body = await new Promise((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port, path: "/api/activities?workspaceId=" + session.id, method: "GET" }, (response) => {
        const chunks = []
        response.on("data", (chunk) => chunks.push(chunk))
        response.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))))
      })
      request.on("error", reject)
      request.end()
    })
    assert.equal(body.desk.notes[0].text, inspected.desk.notes[0].text)
    assert.equal(body.desk.notes[0].text, "Same note in the browser and the CLI.")
    assert.equal(body.state.closure.decision, inspected.closure.decision)
  } finally {
    server.kill()
  }
})

test("P5 later evidence preserves the earlier assessment and the refused decision", () => {
  const session = openWorkspace("ecpd-full")
  const first = previewActivities(session.dir, session.id)
  const report = JSON.parse(fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8")).events.filter((event) => event.kind === "report_snapshot").pop()
  const closure = submitAct(session.dir, session.id, {
    expectedRevision: session.revision,
    requestId: "req-" + "6".repeat(16),
    action: "closure",
    actorRole: "fictional_manager",
    evidenceIds: first.activities.filter((item) => item.action === "formal_escalation_approval")[0].targets[0].evidenceIds,
    targetType: "qualification",
    targetId: null,
  })
  assert.equal(closure.outcome, "refused")
  session.revision = closure.revision
  const task = first.desk.tasks.filter((item) => item.category === "quick_win")[0]
  const noted = desk(session, { command: "note", targetId: task.id, text: "Recorded before the later status." }, "req-" + "7".repeat(16))
  assert.equal(noted.ok, true, noted.errors.join(";"))
  const { appendLaterEvidence } = require("../dist/workspace.js")
  const later = appendLaterEvidence(session.dir, session.id, noted.revision, "req-" + "8".repeat(16))
  assert.equal(later.ok, true, later.errors.join(";"))
  const journal = JSON.parse(fs.readFileSync(path.join(session.dir, session.id, "workspace.json"), "utf8"))
  const kept = journal.events.filter((event) => event.eventId === report.eventId)[0]
  assert.deepEqual(kept, report)
  const refused = journal.events.filter((event) => event.kind === "decision_recorded" && event.action === "closure")[0]
  assert.equal(refused.outcome, "refused")
  const view = previewActivities(session.dir, session.id)
  assert.equal(view.desk.notes[0].text, "Recorded before the later status.")
  assert.notEqual(view.state.closure.decision, "applied")
})
