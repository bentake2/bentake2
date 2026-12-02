const assert = require("assert")
const crypto = require("crypto")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { spawn } = require("child_process")
const { test } = require("node:test")
const { run } = require("../dist/engine.js")
const { allocateFictionalTime, orderByTimeAndId } = require("../dist/lifecycle.js")
const {
  WORKSPACE_SCHEMA,
  WORKSPACE_SCHEMA_P1,
  attachProfile,
  createWorkspace,
  previewActivities,
  resumeWorkspace,
  submitAct,
} = require("../dist/workspace.js")

const root = path.join(__dirname, "..")
const clock = JSON.parse(fs.readFileSync(path.join(root, "fixtures", "ecpd-full", "clock.json"), "utf8"))

function req() {
  return "req-" + crypto.randomBytes(8).toString("hex")
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p2-"))
}

function openAgency(agencyId) {
  const dir = tempRoot()
  const created = createWorkspace(dir, agencyId)
  assert.equal(created.ok, true, (created.errors || []).join(";"))
  return { dir, id: created.workspaceId, revision: created.revision }
}

function journalOf(ctx) {
  return JSON.parse(fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.json"), "utf8"))
}

function useProfile(ctx, profileId) {
  const attached = attachProfile(ctx.dir, ctx.id, profileId, ctx.revision, req())
  assert.equal(attached.ok, true, (attached.errors || []).join(";"))
  ctx.revision = attached.revision
  return attached
}

function viewOf(ctx) {
  const view = previewActivities(ctx.dir, ctx.id)
  assert.equal(view.ok, true, (view.errors || []).join(";"))
  ctx.revision = view.revision
  return view
}

function submitAvailable(ctx, action, patch) {
  const view = viewOf(ctx)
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
  if (patch) Object.assign(body, patch)
  const result = submitAct(ctx.dir, ctx.id, body)
  if (result.revision) ctx.revision = result.revision
  return result
}

function submitEvery(ctx, action) {
  const results = []
  for (;;) {
    const view = viewOf(ctx)
    const activity = view.activities.filter((item) => item.action === action && item.available && item.targets.length)[0]
    if (!activity) return results
    results.push(submitAvailable(ctx, action))
    assert.equal(results[results.length - 1].outcome, "applied", JSON.stringify(results[results.length - 1].errors) + results[results.length - 1].refusalReason)
  }
}

function stateOf(result) {
  return JSON.parse(fs.readFileSync(path.join(result.outDir, "state.json"), "utf8"))
}

test("P2 activation stays on conversation evidence and does not import prerecorded acts", () => {
  const ctx = openAgency("ecpd")
  const attached = useProfile(ctx, "ecpd-full")
  const snapshot = journalOf(ctx).events.filter((event) => event.kind === "source_snapshot").pop()
  assert.deepEqual(snapshot.files["acts.json"], { acts: [] })
  assert.equal(JSON.stringify(snapshot.files).indexOf("act-activate"), -1)
  const activated = submitAvailable(ctx, "manual_activation")
  assert.equal(activated.outcome, "applied", activated.refusalReason)
  assert.equal(activated.fictionalAt, clock.activatedAt)
  assert.notEqual(activated.receivedAt, activated.fictionalAt)
  assert.match(activated.receivedAt, /Z$/)
  assert.match(activated.fictionalAt, /-05:00$/)
  const state = stateOf(activated)
  assert.equal(state.stoppingPoint, "playbook_activated")
  const handoff = fs.readFileSync(path.join(activated.outDir, "urgent-handoff.md"), "utf8")
  assert.match(handoff, /uses only conversation/)
  assert.match(handoff, /Salesforce cases were not read/)
  const view = viewOf(ctx)
  assert.equal(view.handoffGenerated, true)
  const acceptance = view.activities.filter((item) => item.action === "urgent_handoff_acceptance")[0]
  assert.equal(acceptance.available, false)
  assert.match(acceptance.reason, /already generated/)
  const visible = JSON.stringify(view)
  assert.equal(visible.indexOf("SF-"), -1)
  assert.equal(visible.indexOf("JIRA-"), -1)
  assert.equal(JSON.stringify(state).indexOf("SF-"), -1)
  assert.equal(attached.files.indexOf("cases.md"), -1)
})

test("P2-R03 profile agency, identity, and early source access stay separated", () => {
  const ctx = openAgency("ecpd")
  const mismatch = attachProfile(ctx.dir, ctx.id, "npfa", ctx.revision, req())
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.errors.join(" "), /does not match/)
  useProfile(ctx, "ecpd")
  const caseId = JSON.parse(fs.readFileSync(path.join(root, "fixtures", "ecpd", "cases.json"), "utf8")).cases[0].caseId
  const early = submitAct(ctx.dir, ctx.id, {
    expectedRevision: ctx.revision,
    requestId: req(),
    action: "formal_escalation_approval",
    actorRole: "fictional_manager",
    evidenceIds: [caseId],
    targetType: "qualification",
    targetId: null,
  })
  assert.equal(early.ok, false)
  assert.match(early.errors.join(" "), /identity gate/)
  assert.equal(journalOf(ctx).revision, ctx.revision)
  const other = createWorkspace(ctx.dir, "ecpd")
  assert.equal(other.ok, true, (other.errors || []).join(";"))
  const foreign = "evidence-only-in-the-other-workspace"
  const otherFile = path.join(ctx.dir, other.workspaceId, "workspace.json")
  const parsed = JSON.parse(fs.readFileSync(otherFile, "utf8"))
  parsed.events[0].files["conversation.json"].note = foreign
  fs.writeFileSync(otherFile, JSON.stringify(parsed))
  const leaked = submitAct(ctx.dir, ctx.id, {
    expectedRevision: ctx.revision,
    requestId: req(),
    action: "manual_activation",
    actorRole: "initiating_stakeholder",
    evidenceIds: [foreign],
    targetType: "conversation",
    targetId: "conv-ecpd",
  })
  assert.equal(leaked.ok, false)
  assert.match(leaked.errors.join(" "), /outside this workspace/)
  assert.equal(fs.readFileSync(otherFile, "utf8").indexOf("decision_recorded"), -1)
})

test("P2-R01 and P2-R04 a refused identity stays refused and a later confirmation can apply", () => {
  const ctx = openAgency("ecpd")
  useProfile(ctx, "ecpd-full")
  const activated = submitAvailable(ctx, "manual_activation")
  assert.equal(activated.outcome, "applied")
  const view = viewOf(ctx)
  const identity = view.activities.filter((item) => item.action === "identity_confirmation")[0]
  const refused = submitAct(ctx.dir, ctx.id, {
    expectedRevision: view.revision,
    requestId: req(),
    action: "identity_confirmation",
    actorRole: identity.roles[0],
    evidenceIds: ["conv-ecpd"],
    targetType: "identity",
    targetId: "conv-ecpd",
  })
  assert.equal(refused.outcome, "refused")
  assert.equal(refused.replay, undefined)
  const stored = journalOf(ctx).events.filter((event) => event.kind === "decision_recorded" && event.action === "identity_confirmation")[0]
  assert.equal(stored.outcome, "refused")
  assert.equal(stored.replay, false)
  assert.equal(stateOf(refused).stoppingPoint, "playbook_activated")
  const confirmed = submitAvailable(ctx, "identity_confirmation")
  assert.equal(confirmed.outcome, "applied", confirmed.refusalReason)
  assert.equal(stateOf(confirmed).stoppingPoint, "qualification_drafted")
  const again = journalOf(ctx).events.filter((event) => event.action === "identity_confirmation")
  assert.equal(again[0].outcome, "refused")
  assert.equal(again[1].outcome, "applied")
  const handoff = submitAvailable(ctx, "urgent_handoff_acceptance")
  assert.equal(handoff.outcome, "applied", handoff.refusalReason)
  assert.equal(stateOf(handoff).stoppingPoint, "qualification_drafted")
  const tooSoon = submitAct(ctx.dir, ctx.id, {
    expectedRevision: ctx.revision,
    requestId: req(),
    action: "formal_escalation_approval",
    actorRole: "engineering_contact",
    evidenceIds: ["qualification-conv-ecpd"],
    targetType: "qualification",
    targetId: null,
  })
  assert.equal(tooSoon.ok, false)
  assert.match(tooSoon.errors.join(" "), /role is not allowed/)
  const formal = submitAvailable(ctx, "formal_escalation_approval")
  assert.equal(formal.outcome, "applied", formal.refusalReason)
  assert.ok(Date.parse(formal.fictionalAt) > Date.parse(clock.initialAssessmentAsOf))
  assert.equal(stateOf(formal).stoppingPoint, "formal_active_simulated")
})

test("P2-R02 and P2-R04 closure cutoff, reconsideration, and standing stay ordered", () => {
  const ctx = openAgency("ecpd")
  useProfile(ctx, "ecpd-full")
  assert.equal(submitAvailable(ctx, "manual_activation").outcome, "applied")
  assert.equal(submitAvailable(ctx, "identity_confirmation").outcome, "applied")
  assert.equal(submitAvailable(ctx, "urgent_handoff_acceptance").outcome, "applied")
  assert.equal(submitAvailable(ctx, "formal_escalation_approval").outcome, "applied")
  const premature = submitAvailable(ctx, "closure")
  assert.equal(premature.outcome, "refused")
  assert.equal(premature.fictionalAt, clock.closureAssessmentAsOf)
  assert.equal(stateOf(premature).stoppingPoint, "closure_blocked_simulated")
  assert.notEqual(stateOf(premature).operationalAssessment, "supported")
  const firstReport = journalOf(ctx).events.filter((event) => event.kind === "report_snapshot").pop()
  submitEvery(ctx, "lead_acceptance")
  submitEvery(ctx, "support_acceptance")
  submitEvery(ctx, "ownership_acceptance")
  const reviews = ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].map((action) => submitAvailable(ctx, action))
  reviews.forEach((result) => {
    assert.equal(result.outcome, "applied", result.refusalReason)
    assert.ok(Date.parse(result.fictionalAt) > Date.parse(clock.closureAssessmentAsOf))
    assert.ok(Date.parse(result.fictionalAt) < Date.parse(clock.finalReportAsOf))
  })
  const closed = submitAvailable(ctx, "closure")
  assert.equal(closed.outcome, "applied", closed.refusalReason)
  assert.equal(closed.fictionalAt, clock.finalReportAsOf)
  assert.equal(stateOf(closed).stoppingPoint, "closed_simulated")
  assert.equal(stateOf(closed).operationalAssessment, "supported")
  const history = journalOf(ctx).events.filter((event) => event.action === "closure")
  assert.equal(history[0].outcome, "refused")
  assert.equal(history[0].replay, true)
  assert.equal(history[1].outcome, "applied")
  const kept = journalOf(ctx).events.filter((event) => event.eventId === firstReport.eventId)[0]
  assert.deepEqual(kept.files, firstReport.files)
  const standingTooSoon = submitAct(ctx.dir, ctx.id, {
    expectedRevision: journalOf(ctx).revision,
    requestId: req(),
    action: "standing_determination",
    actorRole: "fictional_manager",
    evidenceIds: ["qualification-conv-ecpd"],
    targetType: "qualification",
    targetId: null,
  })
  assert.equal(standingTooSoon.outcome, "applied", standingTooSoon.refusalReason)
  assert.equal(standingTooSoon.fictionalAt, clock.standingAsOf)
  assert.ok(Date.parse(closed.fictionalAt) < Date.parse(standingTooSoon.fictionalAt))
  assert.equal(stateOf(standingTooSoon).stoppingPoint, "standing_recorded_simulated")
  const unknown = openAgency("ecpd")
  useProfile(unknown, "ecpd-full")
  ;["manual_activation", "identity_confirmation", "formal_escalation_approval"].forEach((action) => {
    assert.equal(submitAvailable(unknown, action).outcome, "applied")
  })
  submitEvery(unknown, "lead_acceptance")
  submitEvery(unknown, "support_acceptance")
  submitEvery(unknown, "ownership_acceptance")
  assert.equal(submitAvailable(unknown, "technical_disposition_review").outcome, "applied")
  const satisfaction = submitAvailable(unknown, "satisfaction_review", { satisfactionOutcome: "unknown" })
  assert.equal(satisfaction.outcome, "applied")
  assert.equal(submitAvailable(unknown, "stakeholder_agreement").outcome, "applied")
  const blocked = submitAvailable(unknown, "closure")
  assert.equal(blocked.outcome, "refused")
  assert.match(blocked.refusalReason, /unknown|missing|not confirmed|no acceptance|no ordinary/)
  assert.notEqual(stateOf(blocked).operationalAssessment, "supported")
})

test("P2 a blocked evidence profile does not become a supported closure", () => {
  const ctx = openAgency("ecpd")
  useProfile(ctx, "ecpd")
  ;["manual_activation", "identity_confirmation", "urgent_handoff_acceptance", "formal_escalation_approval"].forEach((action) => {
    const result = submitAvailable(ctx, action)
    assert.equal(result.outcome, "applied", action + " " + result.refusalReason)
  })
  submitEvery(ctx, "lead_acceptance")
  submitEvery(ctx, "support_acceptance")
  submitEvery(ctx, "ownership_acceptance")
  ;["technical_disposition_review", "satisfaction_review", "stakeholder_agreement", "closure"].forEach((action) => {
    const result = submitAvailable(ctx, action)
    if (action === "closure") {
      assert.equal(result.outcome, "refused")
      assert.equal(stateOf(result).stoppingPoint, "closure_blocked_simulated")
      assert.notEqual(stateOf(result).operationalAssessment, "supported")
      return
    }
    assert.equal(result.outcome, "applied", result.refusalReason)
  })
  const earlyStanding = submitAct(ctx.dir, ctx.id, {
    expectedRevision: ctx.revision,
    requestId: req(),
    action: "standing_determination",
    actorRole: "fictional_manager",
    evidenceIds: ["qualification-conv-ecpd"],
    targetType: "qualification",
    targetId: null,
  })
  assert.equal(earlyStanding.outcome, "refused")
  const standingEvent = journalOf(ctx).events.filter((event) => event.action === "standing_determination")[0]
  assert.equal(standingEvent.replay, false)
  const resumed = resumeWorkspace(ctx.dir, ctx.id, path.join(ctx.dir, "resume-out"), "resume-p2")
  assert.equal(resumed.ok, true, (resumed.errors || []).join(";"))
  assert.equal(resumed.stoppingPoint, "closure_blocked_simulated")
  assert.equal(journalOf(ctx).events.filter((event) => event.action === "standing_determination")[0].outcome, "refused")
})

test("P2-R05 duplicate requests, revision conflicts, and authority limits", () => {
  const ctx = openAgency("ecpd")
  useProfile(ctx, "ecpd-full")
  const view = viewOf(ctx)
  const activity = view.activities.filter((item) => item.action === "manual_activation")[0]
  const body = {
    expectedRevision: view.revision,
    requestId: req(),
    action: "manual_activation",
    actorRole: activity.roles[0],
    evidenceIds: activity.targets[0].evidenceIds,
    targetType: activity.targets[0].targetType,
    targetId: activity.targets[0].id,
  }
  const first = submitAct(ctx.dir, ctx.id, body)
  assert.equal(first.outcome, "applied")
  const count = journalOf(ctx).events.filter((event) => event.kind === "decision_recorded").length
  const again = submitAct(ctx.dir, ctx.id, body)
  assert.equal(again.idempotent, true)
  assert.equal(again.actId, first.actId)
  assert.equal(journalOf(ctx).events.filter((event) => event.kind === "decision_recorded").length, count)
  const changed = submitAct(ctx.dir, ctx.id, { ...body, actorRole: "account_executive" })
  assert.equal(changed.ok, false)
  assert.match(changed.errors.join(" "), /request id was already used/)
  const stale = submitAct(ctx.dir, ctx.id, { ...body, requestId: req(), expectedRevision: "rev-1" })
  assert.equal(stale.ok, false)
  assert.match(stale.errors.join(" "), /revision conflict/)
  const role = submitAct(ctx.dir, ctx.id, {
    expectedRevision: journalOf(ctx).revision,
    requestId: req(),
    action: "support_acceptance",
    actorRole: "engineering_contact",
    evidenceIds: ["qualification-conv-ecpd"],
    targetType: "owner",
    targetId: "not-used",
  })
  assert.match(role.errors.join(" "), /role is not allowed/)
  const engineering = submitAct(ctx.dir, ctx.id, {
    expectedRevision: journalOf(ctx).revision,
    requestId: req(),
    action: "engineering_acceptance",
    actorRole: "technical_support",
    evidenceIds: ["qualification-conv-ecpd"],
    targetType: "owner",
    targetId: "not-used",
  })
  assert.match(engineering.errors.join(" "), /role is not allowed/)
  const fixed = attachProfile(ctx.dir, ctx.id, "ecpd", journalOf(ctx).revision, req())
  assert.match(fixed.errors.join(" "), /fixed after the first decision/)
})

test("P2-R02 fictional clock capacity and same-time ordering", () => {
  const decisions = []
  const formal = allocateFictionalTime("formal_escalation_approval", clock, decisions, clock.initialAssessmentAsOf)
  assert.ok(Date.parse(formal) > Date.parse(clock.initialAssessmentAsOf))
  const ordered = orderByTimeAndId([
    { at: clock.finalReportAsOf, actId: "act-0002" },
    { at: clock.finalReportAsOf, actId: "act-0001" },
    { at: clock.activatedAt, actId: "act-0009" },
  ])
  assert.deepEqual(ordered.map((item) => item.actId), ["act-0009", "act-0001", "act-0002"])
  const copied = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-clock-"))
  for (const name of fs.readdirSync(path.join(root, "fixtures", "ecpd-full"))) {
    fs.copyFileSync(path.join(root, "fixtures", "ecpd-full", name), path.join(copied, name))
  }
  const acts = JSON.parse(fs.readFileSync(path.join(copied, "acts.json"), "utf8"))
  const approval = acts.acts.filter((item) => item.action === "formal_escalation_approval")[0]
  approval.at = clock.initialAssessmentAsOf
  fs.writeFileSync(path.join(copied, "acts.json"), JSON.stringify(acts))
  const result = run({ fixtureDir: copied, outRoot: path.join(os.tmpdir(), "sentinel-clock-out"), runId: "clock-boundary" })
  assert.equal(result.ok, false)
  assert.match(result.errors.join(" "), /not after the assessment cutoff/)
})

test("P2-R06 a P1 journal stays readable and the P1 copy is not rewritten", () => {
  const ctx = openAgency("ecpd")
  const live = path.join(ctx.dir, ctx.id, "workspace.json")
  const original = JSON.parse(fs.readFileSync(live, "utf8"))
  original.schema = WORKSPACE_SCHEMA_P1
  fs.writeFileSync(live, JSON.stringify(original, null, 2) + "\n")
  const resumed = resumeWorkspace(ctx.dir, ctx.id, path.join(ctx.dir, "out"), "migrate")
  assert.equal(resumed.ok, true, (resumed.errors || []).join(";"))
  const snapshot = fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.p1.json"), "utf8")
  const preserved = JSON.parse(snapshot)
  assert.equal(preserved.schema, WORKSPACE_SCHEMA_P1)
  assert.equal(preserved.events.some((event) => event.kind === "decision_recorded"), false)
  const upgraded = journalOf(ctx)
  assert.equal(upgraded.schema, WORKSPACE_SCHEMA)
  assert.notEqual(upgraded.schema, WORKSPACE_SCHEMA_P1)
  useProfile({ ...ctx, revision: upgraded.revision }, "ecpd-full")
  const after = fs.readFileSync(path.join(ctx.dir, ctx.id, "workspace.p1.json"), "utf8")
  assert.equal(after, snapshot)
  const born = openAgency("npfa")
  assert.equal(fs.existsSync(path.join(born.dir, born.id, "workspace.p1.json")), false)
  const ignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8")
  assert.match(ignore, /workspaces/)
})

test("P2 CLI and library activation produce the same stopping point", () => {
  const library = openAgency("ecpd")
  useProfile(library, "ecpd-full")
  const libResult = submitAvailable(library, "manual_activation")
  const cliCtx = openAgency("ecpd")
  useProfile(cliCtx, "ecpd-full")
  const view = viewOf(cliCtx)
  const target = view.activities.filter((item) => item.action === "manual_activation")[0].targets[0]
  const out = path.join(cliCtx.dir, "cli-out")
  const child = spawn(process.execPath, [
    path.join(root, "dist", "cli.js"),
    "--out", out,
    "--workspace-root", cliCtx.dir,
    "--workspace", cliCtx.id,
    "--act-action", "manual_activation",
    "--act-role", "initiating_stakeholder",
    "--act-evidence", target.evidenceIds.join(","),
    "--act-target-type", target.targetType,
    "--act-target", target.id,
    "--act-request", req(),
    "--act-revision", view.revision,
  ], { cwd: root })
  let text = ""
  child.stdout.on("data", (chunk) => { text += chunk })
  child.stderr.on("data", (chunk) => { text += chunk })
  return new Promise((resolve, reject) => {
    child.on("exit", (code) => {
      try {
        assert.equal(code, 0, text)
        const parsed = JSON.parse(text)
        assert.equal(parsed.stoppingPoint, stateOf(libResult).stoppingPoint)
        assert.equal(parsed.outcome, "applied")
        resolve()
      } catch (error) {
        reject(error)
      }
    })
  })
})

test("P2-R05 HTTP duplicate submission, isolation, and rejected client fields", async () => {
  const dir = tempRoot()
  const port = 4728
  const child = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: String(port), SENTINEL_WORKSPACES: dir },
  })
  await new Promise((resolve) => child.stdout.once("data", resolve))
  const origin = "http://127.0.0.1:" + port
  async function call(method, pathname, body, headers) {
    const payload = body ? JSON.stringify(body) : ""
    return new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1",
        port,
        path: pathname,
        method,
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          ...(headers || {}),
        },
      }, (response) => {
        const chunks = []
        response.on("data", (chunk) => chunks.push(chunk))
        response.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8")
          let body = {}
          if (raw) {
            try { body = JSON.parse(raw) } catch (error) { body = { raw } }
          }
          resolve({ status: response.statusCode, body })
        })
      })
      request.on("error", reject)
      if (payload) request.write(payload)
      request.end()
    })
  }
  try {
    const listed = await call("GET", "/api/workspaces")
    const token = listed.body.csrfToken
    const created = await call("POST", "/api/workspaces", { agencyId: "ecpd" }, { "X-Sentinel-CSRF": token })
    assert.equal(created.status, 200)
    const id = created.body.workspaceId
    const attached = await call("POST", "/api/profiles", {
      workspaceId: id,
      expectedRevision: created.body.revision,
      profileId: "ecpd-full",
      requestId: req(),
    }, { "X-Sentinel-CSRF": token })
    assert.equal(attached.status, 200, JSON.stringify(attached.body))
    const activities = await call("GET", "/api/activities?workspaceId=" + id)
    assert.equal(JSON.stringify(activities.body).indexOf("SF-"), -1)
    const activation = activities.body.activities.filter((item) => item.action === "manual_activation")[0]
    const attempt = {
      workspaceId: id,
      expectedRevision: activities.body.revision,
      requestId: req(),
      action: "manual_activation",
      actorRole: activation.roles[0],
      evidenceIds: activation.targets[0].evidenceIds,
      targetType: activation.targets[0].targetType,
      targetId: activation.targets[0].id,
    }
    const first = await call("POST", "/api/acts", attempt, { "X-Sentinel-CSRF": token })
    const second = await call("POST", "/api/acts", attempt, { "X-Sentinel-CSRF": token })
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.equal(second.body.idempotent, true)
    assert.equal(second.body.actId, first.body.actId)
    const file = JSON.parse(fs.readFileSync(path.join(dir, id, "workspace.json"), "utf8"))
    assert.equal(file.events.filter((event) => event.kind === "decision_recorded").length, 1)
    const conflict = await call("POST", "/api/acts", { ...attempt, actorRole: "account_executive" }, { "X-Sentinel-CSRF": token })
    assert.equal(conflict.status, 409)
    const injected = await call("POST", "/api/acts", { ...attempt, requestId: req(), stoppingPoint: "closed_simulated" }, { "X-Sentinel-CSRF": token })
    assert.equal(injected.status, 400)
    const badOrigin = await call("POST", "/api/acts", { ...attempt, requestId: req() }, { "X-Sentinel-CSRF": token, Origin: "http://evil.example" })
    assert.equal(badOrigin.status, 403)
    const badHost = await call("GET", "/api/activities?workspaceId=" + id, null, { Host: "evil.example" })
    assert.equal(badHost.status, 403)
    const missingToken = await call("POST", "/api/acts", { ...attempt, requestId: req() })
    assert.equal(missingToken.status, 403)
    const huge = "x".repeat(3000)
    const oversized = await call("POST", "/api/acts", { ...attempt, requestId: req(), evidenceIds: [huge] }, { "X-Sentinel-CSRF": token })
    assert.equal(oversized.status, 413)
    const escaped = await call("GET", "/api/activities?workspaceId=../secret")
    assert.equal(escaped.status, 400)
    const page = fs.readFileSync(path.join(root, "demo-ui", "public", "index.html"), "utf8")
    const script = fs.readFileSync(path.join(root, "demo-ui", "public", "app.js"), "utf8")
    assert.match(page, /not authenticated organizational authority/)
    assert.match(script, /The page does not decide/)
    assert.match(page, /v0\.2 fictional workspace/)
  } finally {
    child.kill()
  }
})

test("P2 closure exception does not support the operational assessment", () => {
  const ctx = openAgency("ecpd")
  useProfile(ctx, "ecpd")
  ;["manual_activation", "identity_confirmation", "formal_escalation_approval"].forEach((action) => {
    assert.equal(submitAvailable(ctx, action).outcome, "applied")
  })
  const exception = submitAct(ctx.dir, ctx.id, {
    expectedRevision: ctx.revision,
    requestId: req(),
    action: "closure_exception",
    actorRole: "fictional_manager",
    evidenceIds: ["qualification-conv-ecpd"],
    targetType: "qualification",
    targetId: null,
  })
  assert.equal(exception.ok, true, (exception.errors || []).join(";"))
  assert.notEqual(stateOf(exception).operationalAssessment, "supported")
  assert.notEqual(stateOf(exception).stoppingPoint, "standing_recorded_simulated")
})
