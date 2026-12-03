const assert = require("assert")
const { spawn, spawnSync } = require("child_process")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { test } = require("node:test")
const { appendLaterEvidence, configureSources, createWorkspace, generateReport, previewActivities, resumeWorkspace, submitAct, submitDesk } = require("../dist/workspace.js")
const {
  cancelJob,
  configureProvider,
  correlateEvidence,
  disableProvider,
  enqueueSync,
  governanceFromEvidence,
  integrationView,
  proposeFromEvidence,
  recordMcpEvidence,
  runDueJobs,
} = require("../dist/integration.js")
const { MCP_ENDPOINTS, mcpEndpointAllowed } = require("../dist/mcp-client.js")
const { callLoopback, verifyLoopback } = require("../mcp/transport.cjs")

const root = path.resolve(__dirname, "..")
const asOf = "2026-12-03T15:00:00.000Z"
const later = "2026-12-03T18:00:00.000Z"
let requestCount = 0

function req() {
  requestCount += 1
  return "req-" + requestCount.toString(16).padStart(16, "0")
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-v3-"))
}

function workspace() {
  const dir = tempRoot()
  const created = createWorkspace(dir, "ecpd")
  assert.equal(created.ok, true, (created.errors || []).join(";"))
  return { dir, id: created.workspaceId, revision: created.revision }
}

function sync(session, providerId, identityConfirmed, extra) {
  const queued = enqueueSync(session.dir, Object.assign({
    providerId,
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed,
    requestId: req(),
    asOf,
  }, extra || {}))
  assert.equal(queued.ok, true, (queued.errors || []).join(";"))
  runDueJobs(session.dir, asOf)
  return integrationView(session.dir, asOf).jobs.filter((item) => item.jobId === queued.job.jobId)[0]
}

test("V3 synthetic providers stay disconnected from live systems", () => {
  const dir = tempRoot()
  const view = integrationView(dir, asOf)
  assert.deepEqual(view.providers.map((item) => item.providerId), ["slack", "salesforce", "jira", "intelligence"])
  for (const card of view.providers) {
    assert.equal(card.mode, "synthetic")
    assert.equal(card.connectionState, "synthetic_available")
    assert.equal(card.authorizationStatus, "unresolved")
    assert.equal(card.cursorBound, false)
    assert.notEqual(card.connectionState, "connected")
  }
  const live = configureProvider(dir, "salesforce", "live")
  assert.equal(live.ok, false)
  assert.match(live.errors.join(" "), /live provider is disabled/)
  assert.equal(live.provider.connectionState, "disabled")
  assert.notEqual(live.provider.connectionState, "connected")
  const restored = configureProvider(dir, "salesforce", "synthetic")
  assert.equal(restored.ok, true)
  assert.equal(fs.existsSync(path.join(root, "workspaces", "_sentinel")), false)
})

test("V3 Slack retrieval preserves preliminary evidence and drops direct messages", () => {
  const session = workspace()
  const job = sync(session, "slack", false)
  assert.equal(job.status, "succeeded")
  assert.equal(job.outcome, "found")
  const view = integrationView(session.dir, asOf)
  const texts = view.jobs[0] && null
  const stored = JSON.parse(fs.readFileSync(path.join(session.dir, "_sentinel", "integration.json"), "utf8"))
  const slack = stored.evidence.filter((item) => item.providerId === "slack")
  assert.equal(slack.filter((item) => item.sourceId === "msg-ecpd-0001").length, 2)
  assert.equal(slack.filter((item) => item.sourceId === "msg-ecpd-0001" && item.duplicate).length, 1)
  assert.equal(slack.some((item) => item.sourceId === "dm-0001"), false)
  assert.equal(slack.every((item) => item.untrusted === true), true)
  assert.equal(governanceFromEvidence(slack.map((item) => item.text).join(" ")), null)
  const proposal = proposeFromEvidence(slack.map((item) => ({ evidenceId: item.evidenceId, text: item.text })))
  assert.equal(proposal.closure, null)
  assert.equal(proposal.standing, null)
  assert.equal(proposal.score, null)
  assert.equal(proposal.recommendations.every((item) => item.evidenceIds.length > 0), true)
  assert.equal(texts, null)
})

test("V3 unconfirmed identity blocks agency-scoped retrieval and stays deduplicated", () => {
  const session = workspace()
  sync(session, "slack", false)
  const denied = sync(session, "salesforce", false)
  assert.equal(denied.outcome, "access_denied")
  assert.match(denied.error, /unconfirmed/)
  const again = enqueueSync(session.dir, {
    providerId: "salesforce",
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed: false,
    requestId: req(),
    asOf,
  })
  runDueJobs(session.dir, asOf)
  const open = integrationView(session.dir, asOf).interventions.filter((item) => item.reason === "agency identity is unconfirmed")
  assert.equal(open.length, 1)
  assert.equal(again.ok, true)
  const stored = JSON.parse(fs.readFileSync(path.join(session.dir, "_sentinel", "integration.json"), "utf8"))
  assert.equal(stored.evidence.some((item) => item.providerId === "salesforce"), false)
})

test("V3 confirmed retrieval correlates one agency and omits another", () => {
  const session = workspace()
  const slack = sync(session, "slack", true)
  const salesforce = sync(session, "salesforce", true)
  const jira = sync(session, "jira", true)
  assert.equal(salesforce.outcome, "found")
  assert.equal(jira.outcome, "found")
  const stored = JSON.parse(fs.readFileSync(path.join(session.dir, "_sentinel", "integration.json"), "utf8"))
  assert.equal(stored.evidence.some((item) => item.sourceId === "SF-NPFA-01"), false)
  assert.equal(stored.evidence.some((item) => item.sourceId === "JIRA-NPFA-010"), false)
  const links = correlateEvidence(stored.evidence.filter((item) => item.workspaceId === session.id))
  assert.equal(links.some((item) => item.kind === "salesforce"), true)
  assert.equal(links.some((item) => item.kind === "jira"), true)
  assert.equal(slack.evidenceIds.length > 0, true)
  const ambiguous = stored.interventions.filter((item) => item.reason === "ambiguous agency identity")
  assert.equal(ambiguous.length, 1)
})

test("V3 jobs retry a rate limit, pause on authentication failure, and survive a new process", () => {
  const session = workspace()
  const limited = enqueueSync(session.dir, {
    providerId: "slack",
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed: false,
    requestId: req(),
    asOf,
    simulate: "rate_limit",
  })
  assert.equal(limited.ok, true, limited.errors.join(";"))
  runDueJobs(session.dir, asOf)
  const waiting = integrationView(session.dir, asOf).jobs.filter((item) => item.jobId === limited.job.jobId)[0]
  assert.equal(waiting.status, "queued")
  assert.equal(waiting.error, "rate limit")
  const second = new Date(Date.parse(asOf) + 2000).toISOString()
  runDueJobs(session.dir, second)
  assert.equal(integrationView(session.dir, second).jobs.filter((item) => item.jobId === limited.job.jobId)[0].status, "queued")
  const third = new Date(Date.parse(asOf) + 10000).toISOString()
  runDueJobs(session.dir, third)
  const done = integrationView(session.dir, third).jobs.filter((item) => item.jobId === limited.job.jobId)[0]
  assert.equal(done.status, "succeeded")
  assert.equal(done.attempt, 3)

  const expired = enqueueSync(session.dir, {
    providerId: "jira",
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed: true,
    requestId: req(),
    asOf: later,
    simulate: "authentication_expired",
  })
  runDueJobs(session.dir, later)
  const failed = integrationView(session.dir, later).jobs.filter((item) => item.jobId === expired.job.jobId)[0]
  assert.equal(failed.outcome, "authentication_expired")
  const follow = enqueueSync(session.dir, {
    providerId: "jira",
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed: true,
    requestId: req(),
    asOf: later,
  })
  runDueJobs(session.dir, later)
  const paused = integrationView(session.dir, later).jobs.filter((item) => item.jobId === follow.job.jobId)[0]
  assert.equal(paused.status, "paused")
  assert.equal(integrationView(session.dir, later).interventions.filter((item) => item.reason === "authentication expired").length, 1)

  const reader = spawnSync(process.execPath, ["-e", "const { integrationView } = require('./dist/integration.js'); const view = integrationView(process.argv[1], process.argv[2]); process.stdout.write(String(view.jobs.length))", session.dir, later], { cwd: root, encoding: "utf8" })
  assert.equal(reader.status, 0, reader.stderr)
  assert.equal(Number(reader.stdout) > 0, true)
})

test("V3 cancellation, partial retrieval, disable, and staleness stay explicit", () => {
  const session = workspace()
  const queued = enqueueSync(session.dir, {
    providerId: "slack",
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed: false,
    requestId: req(),
    asOf,
  })
  const cancelled = cancelJob(session.dir, queued.job.jobId)
  assert.equal(cancelled.ok, true, cancelled.errors.join(";"))
  runDueJobs(session.dir, asOf)
  assert.equal(integrationView(session.dir, asOf).jobs[0].status, "cancelled")
  const partial = sync(session, "salesforce", true, { partial: true })
  assert.equal(partial.outcome, "partial")
  const stored = JSON.parse(fs.readFileSync(path.join(session.dir, "_sentinel", "integration.json"), "utf8"))
  const salesforce = stored.evidence.filter((item) => item.providerId === "salesforce")[0]
  assert.equal(salesforce.coverage, "partial")
  assert.equal(salesforce.text.includes("status"), false)
  assert.equal(disableProvider(session.dir, "jira").ok, true)
  const blocked = enqueueSync(session.dir, {
    providerId: "jira",
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed: true,
    requestId: req(),
    asOf,
  })
  assert.equal(blocked.ok, false)
  assert.match(blocked.errors.join(" "), /disabled/)
  const stale = integrationView(session.dir, "2026-12-03T20:00:00.000Z")
  assert.equal(stale.providers.filter((item) => item.providerId === "salesforce")[0].freshness, "stale")
  const same = enqueueSync(session.dir, {
    providerId: "slack",
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed: false,
    requestId: queued.job.requestId,
    asOf,
  })
  assert.equal(same.job.jobId, queued.job.jobId)
})

test("V3 the standalone server refuses a live mode and does not trust a client identity flag", async () => {
  const session = workspace()
  const child = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: "0", SENTINEL_WORKSPACES: session.dir, SENTINEL_BACKGROUND: "0" },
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
        const call = http.request({ hostname: "127.0.0.1", port, method, path: urlPath, headers: headers || {} }, (res) => {
          const chunks = []
          res.on("data", (chunk) => chunks.push(chunk))
          res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }))
        })
        call.on("error", reject)
        if (body) call.write(body)
        call.end()
      })
    }
    const token = JSON.parse((await request("GET", "/api/integrations")).body).csrfToken
    const headers = { "Content-Type": "application/json", Origin: "http://127.0.0.1:" + port, "X-Sentinel-CSRF": token }
    const live = await request("POST", "/api/integrations/mode", JSON.stringify({ providerId: "slack", mode: "live" }), headers)
    assert.equal(live.status, 403)
    assert.match(live.body, /live provider is disabled/)
    const extra = await request("POST", "/api/integrations/sync", JSON.stringify({
      workspaceId: session.id,
      providerId: "salesforce",
      requestId: req(),
      identityConfirmed: true,
    }), headers)
    assert.equal(extra.status, 400)
    const synthetic = configureProvider(session.dir, "slack", "synthetic")
    assert.equal(synthetic.ok, true)
    const sync = await request("POST", "/api/integrations/sync", JSON.stringify({
      workspaceId: session.id,
      providerId: "salesforce",
      requestId: req(),
    }), headers)
    assert.equal(sync.status, 200, sync.body)
    const body = JSON.parse(sync.body)
    assert.equal(body.liveConnected, false)
    assert.equal(body.job.outcome, "access_denied")
    assert.equal(fs.existsSync(path.join(root, "workspaces", session.id)), false)
  } finally {
    child.kill()
  }
})

test("V3 the synthetic demonstration keeps retrieval beside the existing lifecycle", () => {
  const session = workspace()
  const slack = sync(session, "slack", false)
  assert.equal(slack.outcome, "found")
  const blocked = sync(session, "salesforce", false)
  assert.equal(blocked.outcome, "access_denied")
  let revision = session.revision
  const configured = configureSources(session.dir, session.id, "ecpd", revision, req())
  assert.equal(configured.ok, true, configured.errors.join(";"))
  revision = configured.revision
  for (const action of ["manual_activation", "identity_confirmation"]) {
    const preview = previewActivities(session.dir, session.id)
    const activity = preview.activities.filter((item) => item.action === action && item.available)[0]
    assert.ok(activity, action)
    const recorded = submitAct(session.dir, session.id, {
      expectedRevision: revision,
      requestId: req(),
      action,
      actorRole: activity.roles[0],
      evidenceIds: activity.targets[0].evidenceIds,
      targetType: activity.targets[0].targetType,
      targetId: activity.targets[0].id,
    })
    assert.equal(recorded.outcome, "applied", action + " " + recorded.refusalReason)
    revision = recorded.revision
  }
  assert.equal(previewActivities(session.dir, session.id).state.lifecycle.identity, "completed")
  const salesforce = sync(session, "salesforce", true)
  const jira = sync(session, "jira", true, { partial: false })
  const proposal = sync(session, "intelligence", true)
  assert.equal(salesforce.outcome, "found")
  assert.equal(jira.outcome, "found")
  assert.equal(proposal.outcome, "found")
  const stored = JSON.parse(fs.readFileSync(path.join(session.dir, "_sentinel", "integration.json"), "utf8"))
  assert.equal(correlateEvidence(stored.evidence).length > 0, true)
  assert.equal(proposeFromEvidence(stored.evidence).score, null)
  const board = previewActivities(session.dir, session.id)
  const task = board.desk.tasks.filter((item) => item.evidenceIds.length)[0]
  assert.ok(task)
  const noted = submitDesk(session.dir, session.id, {
    expectedRevision: revision,
    requestId: req(),
    command: "note",
    actorRole: "technical_support",
    targetType: "action",
    targetId: task.id,
    text: "Synthetic follow-up stays a note.",
    evidenceIds: [],
    status: "",
    dueAt: null,
  })
  assert.equal(noted.ok, true, noted.errors.join(";"))
  revision = noted.revision
  const progressRequest = req()
  const progress = generateReport(session.dir, session.id, {
    expectedRevision: revision,
    requestId: progressRequest,
    reportType: "progress",
    cutoff: "2026-11-06T17:00:00-05:00",
  })
  assert.equal(progress.ok, true, progress.errors.join(";"))
  revision = progress.revision
  const firstReport = progress.content
  const closure = submitAct(session.dir, session.id, {
    expectedRevision: revision,
    requestId: req(),
    action: "closure",
    actorRole: "fictional_manager",
    evidenceIds: board.activities.filter((item) => item.action === "formal_escalation_approval")[0].targets[0].evidenceIds,
    targetType: "qualification",
    targetId: null,
  })
  assert.equal(closure.outcome, "refused")
  revision = closure.revision
  const later = appendLaterEvidence(session.dir, session.id, revision, req())
  assert.equal(later.ok, true, later.errors.join(";"))
  const after = previewActivities(session.dir, session.id)
  assert.notEqual(after.state.closure.decision, "applied")
  assert.notEqual(after.state.lifecycle.standing, "completed")
  const reread = generateReport(session.dir, session.id, {
    expectedRevision: progress.revision,
    requestId: progressRequest,
    reportType: "progress",
    cutoff: "2026-11-06T17:00:00-05:00",
  })
  assert.equal(reread.idempotent, true)
  assert.equal(reread.content, firstReport)
  assert.equal(disableProvider(session.dir, "jira").ok, true)
  const continued = sync(session, "slack", true)
  assert.equal(continued.status, "succeeded")
  assert.equal(continued.outcome, "not_found")
  const jiraBlocked = enqueueSync(session.dir, {
    providerId: "jira",
    workspaceId: session.id,
    agencyId: "ecpd",
    identityConfirmed: true,
    requestId: req(),
    asOf,
  })
  assert.equal(jiraBlocked.ok, false)
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-v3-resume-"))
  const resumed = resumeWorkspace(session.dir, session.id, out, "v3-demo", false)
  assert.equal(resumed.ok, true, (resumed.errors || []).join(";"))
  const reader = spawnSync(process.execPath, ["-e", "const { integrationView }=require('./dist/integration.js'); const view=integrationView(process.argv[1], process.argv[2]); process.stdout.write(view.jobs.length + ' ' + view.interventions.length)", session.dir, asOf], { cwd: root, encoding: "utf8" })
  assert.equal(reader.status, 0, reader.stderr)
  const parts = reader.stdout.split(" ")
  assert.equal(Number(parts[0]) > 0, true)
  assert.equal(Number(parts[1]) > 0, true)
})

test("V3 an independent MCP client stays on loopback until a client is registered", async () => {
  assert.equal(MCP_ENDPOINTS.every((item) => item.independentClient === "not_registered" && item.liveReads === "disabled"), true)
  assert.equal(mcpEndpointAllowed("https://mcp.slack.com/mcp"), false)
  assert.equal(mcpEndpointAllowed("https://mcp.atlassian.com/v2/mcp"), false)
  const refused = await callLoopback("https://mcp.slack.com/mcp", "slack_read_allowlisted_channel", {})
  assert.equal(refused.ok, false)
  const write = await callLoopback("http://127.0.0.1:9/mcp", "jira_transition", {})
  assert.match(write.errors.join(" "), /not read-only/)
  const server = http.createServer((request, response) => {
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => {
      const message = JSON.parse(Buffer.concat(chunks).toString("utf8"))
      let result = { tools: [] }
      if (message.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "synthetic", version: "0" } }
      if (message.method === "tools/list") result = { tools: [{ name: "slack_read_allowlisted_channel" }, { name: "salesforce_read_case" }, { name: "jira_transition" }] }
      if (message.method === "tools/call") {
        result = { content: [{ type: "text", text: JSON.stringify({ records: [
          { sourceId: "msg-mcp-0001", agencyId: "ecpd", text: "Synthetic MCP channel note.", sourceAt: "2026-11-02T09:40:00-05:00" },
          { sourceId: "msg-mcp-0002", agencyId: "npfa", text: "Other agency note.", sourceAt: "2026-11-02T09:41:00-05:00" },
        ] }) }] }
      }
      response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "synthetic-session" })
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }))
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address()
    const url = "http://127.0.0.1:" + address.port + "/mcp"
    const verified = await verifyLoopback(url)
    assert.equal(verified.ok, true, (verified.errors || []).join(";"))
    assert.deepEqual(verified.readTools, ["slack_read_allowlisted_channel", "salesforce_read_case"])
    const called = await callLoopback(url, "slack_read_allowlisted_channel", {})
    assert.equal(called.ok, true, (called.errors || []).join(";"))
    const session = workspace()
    const saved = recordMcpEvidence(session.dir, {
      providerId: "slack",
      workspaceId: session.id,
      agencyId: "ecpd",
      identityConfirmed: false,
      requestId: req(),
      asOf,
      rows: called.records,
    })
    assert.equal(saved.ok, true, saved.errors.join(";"))
    assert.equal(saved.stored, 1)
    const blocked = recordMcpEvidence(session.dir, {
      providerId: "salesforce",
      workspaceId: session.id,
      agencyId: "ecpd",
      identityConfirmed: false,
      requestId: req(),
      asOf,
      rows: called.records,
    })
    assert.equal(blocked.ok, false)
    const stored = JSON.parse(fs.readFileSync(path.join(session.dir, "_sentinel", "integration.json"), "utf8"))
    assert.equal(stored.evidence.length, 1)
    assert.equal(stored.evidence[0].untrusted, true)
    assert.match(stored.evidence[0].reference, /^mcp:slack:/)
    assert.equal(stored.providers.every((item) => item.mcpClient === "not_registered"), true)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
