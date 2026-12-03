"use strict"

const http = require("http")
const fs = require("fs")
const os = require("os")
const path = require("path")
const crypto = require("crypto")
const { assertNodeVersion } = require("../dist/guard.js")
const { run } = require("../dist/engine.js")
const { AGENCIES, appendLaterEvidence, attachProfile, configureSources, createWorkspace, generateReport, listWorkspaceSummaries, loadProfiles, previewActivities, readSavedReport, resumeWorkspace, saveNewSnapshot, submitAct, submitDesk } = require("../dist/workspace.js")
const { cancelJob, configureProvider, disableProvider, enqueueSync, integrationView, runDueJobs } = require("../dist/integration.js")

const CSRF = crypto.randomBytes(32).toString("hex")

const HOST = "127.0.0.1"
const PORT = process.env.SENTINEL_PORT ? Number(process.env.SENTINEL_PORT) : 4710
const PUBLIC = path.join(__dirname, "public")
const FIXTURES = path.resolve(__dirname, "..", "fixtures")
const OUT = path.join(os.tmpdir(), "sentinel-demo-ui")
const WORKSPACES = process.env.SENTINEL_WORKSPACES || path.join(__dirname, "..", "workspaces")

const SCENARIOS = [
  { id: "ecpd-full", agency: "Example County Police Department", title: "Example County — fully supported operational restoration" },
  { id: "ecpd-restored", agency: "Example County Police Department", title: "Example County — partial operational restoration" },
  { id: "ecpd", agency: "Example County Police Department", title: "Example County — unsuccessful operational restoration" },
  { id: "ecpd-no-acts", agency: "Example County Police Department", title: "Example County — no activation" },
  { id: "ecpd-identity-only", agency: "Example County Police Department", title: "Example County — identity confirmation only" },
  { id: "ambiguous", agency: "Ambiguous agency identity", title: "Ambiguous agency identity" },
  { id: "npfa", agency: "North Pier Fire Authority", title: "North Pier Fire Authority" },
  { id: "ecpd-plan", agency: "Example County Police Department", title: "Example County — modified source record" },
]

const STATIC = {
  "/": "index.html",
  "/index.html": "index.html",
  "/app.css": "app.css",
  "/app.js": "app.js",
  "/view.js": "view.js",
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
}

const REPORTS = new Set([
  "activation.md", "urgent-handoff.md", "assessment.md", "qualification.md", "cases.md", "jira.md",
  "ownership.md", "actions.md", "progress.md", "ledger.md", "audit.md", "corrections.md",
  "closure-readiness.md", "closure-report.md", "standing.md", "history.md", "sources.md", "intelligence.md", "index.md",
])

function fixtureDir(id) {
  if (!/^[a-z0-9-]{1,40}$/.test(id)) return ""
  const known = SCENARIOS.some((item) => item.id === id)
  if (!known) return ""
  const resolved = path.resolve(FIXTURES, id)
  const relative = path.relative(FIXTURES, resolved)
  if (relative.startsWith("..") || path.isAbsolute(relative) || relative !== id) return ""
  return resolved
}

function send(res, status, body, type) {
  const payload = Buffer.from(body)
  res.writeHead(status, {
    "Content-Type": type || "text/plain; charset=utf-8",
    "Content-Length": payload.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'none'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  })
  res.end(payload)
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value), "application/json; charset=utf-8")
}

function sendDownload(res, reportId, body) {
  const payload = Buffer.from(body)
  res.writeHead(200, {
    "Content-Type": "text/markdown; charset=utf-8",
    "Content-Length": payload.length,
    "Content-Disposition": "attachment; filename=\"" + reportId + ".md\"",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'none'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  })
  res.end(payload)
}

function loopback(req) {
  const address = req.socket.remoteAddress
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1"
}

function hostOk(req) {
  const host = String(req.headers.host || "")
  const port = req.socket.localPort
  return host === "127.0.0.1:" + port || host === "localhost:" + port
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > 2048) {
        const error = new Error("body too large")
        error.status = 413
        reject(error)
        req.pause()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

function persistScenario(id) {
  const dir = fixtureDir(id)
  if (!dir) return { ok: false, errors: ["unknown scenario"] }
  return saveNewSnapshot(WORKSPACES, dir)
}

function authorizePost(req, res) {
  const port = req.socket.localPort
  const origin = req.headers.origin
  if (origin === undefined) {
    sendJson(res, 403, { ok: false, errors: ["origin is required"] })
    return false
  }
  if (String(origin) !== "http://127.0.0.1:" + port) {
    sendJson(res, 403, { ok: false, errors: ["origin is not allowed"] })
    return false
  }
  const token = req.headers["x-sentinel-csrf"]
  if (token === undefined) {
    sendJson(res, 403, { ok: false, errors: ["csrf token is required"] })
    return false
  }
  if (String(token) !== CSRF) {
    sendJson(res, 403, { ok: false, errors: ["csrf token is invalid"] })
    return false
  }
  return true
}

function executeScenario(id) {
  const dir = fixtureDir(id)
  if (!dir) return { status: 400, body: { ok: false, errors: ["unknown scenario"] } }
  const saved = persistScenario(id)
  if (!saved.ok) return { status: 422, body: { ok: false, errors: saved.errors } }
  const result = run({
    fixtureDir: dir,
    outRoot: OUT,
    runId: "ui-" + id,
  })
  if (!result.ok) return { status: 422, body: { ok: false, errors: result.errors, stoppingPoint: result.stoppingPoint } }
  const statePath = path.join(result.outDir, "state.json")
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"))
  const files = {}
  for (const name of result.files) {
    if (!REPORTS.has(name)) continue
    const full = path.resolve(result.outDir, name)
    const relative = path.relative(result.outDir, full)
    if (relative !== name) continue
    files[name] = fs.readFileSync(full, "utf8")
  }
  return {
    status: 200,
    body: {
      ok: true,
      scenarioId: id,
      runId: state.runId,
      stoppingPoint: state.stoppingPoint,
      recommendation: state.recommendation,
      actionIds: state.actionIds,
      sourceMinimum: state.sourceMinimum,
      simulatedMinimum: state.simulatedMinimum,
      fictional: state.fictional === true,
      state,
      files,
      workspaceId: saved.workspaceId,
      agencyId: saved.agencyId,
      fixtureId: saved.fixtureId,
      mode: saved.mode,
      workspaceSaved: true,
      resumed: false,
      recomputed: false,
    },
  }
}

function resumeScenario(id) {
  if (!fixtureDir(id) && listWorkspaceSummaries(WORKSPACES).every((item) => item.workspaceId !== id)) {
    return { status: 400, body: { ok: false, errors: ["unknown workspace"] } }
  }
  const result = resumeWorkspace(WORKSPACES, id, OUT, "ui-open-" + id, false)
  if (!result.ok) return { status: 422, body: { ok: false, errors: result.errors, stoppingPoint: result.stoppingPoint } }
  const statePath = path.join(result.outDir, "state.json")
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"))
  const files = {}
  for (const name of result.files) {
    if (!REPORTS.has(name)) continue
    const full = path.resolve(result.outDir, name)
    if (path.relative(result.outDir, full) !== name) continue
    files[name] = fs.readFileSync(full, "utf8")
  }
  return {
    status: 200,
    body: {
      ok: true,
      scenarioId: id,
      runId: state.runId,
      stoppingPoint: state.stoppingPoint,
      recommendation: state.recommendation,
      actionIds: state.actionIds,
      sourceMinimum: state.sourceMinimum,
      simulatedMinimum: state.simulatedMinimum,
      fictional: state.fictional === true,
      state,
      files,
      workspaceId: id,
      agencyId: result.agencyId,
      fixtureId: result.fixtureId,
      mode: result.mode,
      revision: result.revision,
      reportSnapshots: result.reportSnapshots,
      workspaceSaved: false,
      resumed: false,
      recomputed: result.recomputed === true,
    },
  }
}

function handle(req, res) {
  if (!loopback(req) || !hostOk(req)) {
    send(res, 403, "forbidden")
    return
  }
  let pathname = ""
  try {
    pathname = new URL(req.url || "/", "http://127.0.0.1").pathname
  } catch (error) {
    send(res, 400, "bad request")
    return
  }
  if (pathname.indexOf("..") !== -1 || pathname.indexOf("\\") !== -1 || pathname.indexOf("\0") !== -1) {
    send(res, 400, "bad request")
    return
  }
  if (req.method === "GET" && Object.prototype.hasOwnProperty.call(STATIC, pathname)) {
    const filename = STATIC[pathname]
    const full = path.resolve(PUBLIC, filename)
    if (path.relative(PUBLIC, full) !== filename) {
      send(res, 400, "bad request")
      return
    }
    send(res, 200, fs.readFileSync(full), TYPES[path.extname(filename)])
    return
  }
  if (req.method === "GET" && pathname === "/api/scenarios") {
    sendJson(res, 200, { scenarios: SCENARIOS, agencies: AGENCIES, csrfToken: CSRF })
    return
  }
  if (req.method === "GET" && pathname === "/api/workspaces") {
    sendJson(res, 200, { workspaces: listWorkspaceSummaries(WORKSPACES), fictional: true, recordClass: "local_fictional", archive: false, csrfToken: CSRF })
    return
  }
  if (req.method === "GET" && pathname === "/api/profiles") {
    sendJson(res, 200, { profiles: loadProfiles(), csrfToken: CSRF })
    return
  }
  if (req.method === "GET" && (pathname === "/api/integrations" || pathname === "/api/jobs" || pathname === "/api/interventions")) {
    const view = integrationView(WORKSPACES, new Date().toISOString())
    sendJson(res, 200, { ok: true, fictional: true, liveConnected: false, ...view, csrfToken: CSRF })
    return
  }
  if (req.method === "GET" && pathname === "/api/activities") {
    const url = new URL(req.url || "/", "http://127.0.0.1")
    const workspaceId = url.searchParams.get("workspaceId") || ""
    if (!/^ws-[a-f0-9]{16}$/.test(workspaceId)) {
      sendJson(res, 400, { ok: false, errors: ["workspaceId is required"] })
      return
    }
    const preview = previewActivities(WORKSPACES, workspaceId)
    sendJson(res, preview.ok ? 200 : 422, scrubPreview(preview))
    return
  }
  if (req.method === "POST" && !authorizePost(req, res)) return
  if (req.method === "POST" && pathname === "/api/workspaces") {
    readJson(req, res, ["agencyId"], (body) => {
      if (typeof body.agencyId !== "string") {
        sendJson(res, 400, { ok: false, errors: ["agencyId is required"] })
        return
      }
      const created = createWorkspace(WORKSPACES, body.agencyId)
      if (!created.ok) {
        sendJson(res, 422, { ok: false, errors: created.errors, stoppingPoint: created.stoppingPoint })
        return
      }
      sendJson(res, 200, packWorkspace(created, created.workspaceId))
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/run") {
    const type = String(req.headers["content-type"] || "")
    if (type.indexOf("application/json") !== 0) {
      sendJson(res, 415, { ok: false, errors: ["content type must be application/json"] })
      return
    }
    readBody(req).then((raw) => {
      let body = null
      try {
        body = JSON.parse(raw)
      } catch (error) {
        sendJson(res, 400, { ok: false, errors: ["malformed JSON"] })
        return
      }
      if (!body || typeof body.scenarioId !== "string" || Object.keys(body).length !== 1) {
        sendJson(res, 400, { ok: false, errors: ["scenarioId is required"] })
        return
      }
      const outcome = executeScenario(body.scenarioId)
      sendJson(res, outcome.status, outcome.body)
    }).catch((error) => {
      if (!res.headersSent) sendJson(res, error.status || 400, { ok: false, errors: [error.message || "request rejected"] })
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/resume") {
    const type = String(req.headers["content-type"] || "")
    if (type.indexOf("application/json") !== 0) {
      sendJson(res, 415, { ok: false, errors: ["content type must be application/json"] })
      return
    }
    readBody(req).then((raw) => {
      let body = null
      try {
        body = JSON.parse(raw)
      } catch (error) {
        sendJson(res, 400, { ok: false, errors: ["malformed JSON"] })
        return
      }
      if (!body || typeof body.workspaceId !== "string" || Object.keys(body).length !== 1) {
        sendJson(res, 400, { ok: false, errors: ["workspaceId is required"] })
        return
      }
      const outcome = resumeScenario(body.workspaceId)
      sendJson(res, outcome.status, outcome.body)
    }).catch((error) => {
      if (!res.headersSent) sendJson(res, error.status || 400, { ok: false, errors: [error.message || "request rejected"] })
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/sources") {
    readExact(req, res, ["workspaceId", "expectedRevision", "datasetId", "requestId"], [], (body) => {
      const configured = configureSources(WORKSPACES, body.workspaceId, body.datasetId, body.expectedRevision, body.requestId)
      if (!configured.ok || !configured.outDir) {
        sendJson(res, statusFor(configured), { ok: false, errors: configured.errors, revision: configured.revision })
        return
      }
      sendJson(res, 200, packWorkspace(configured, configured.workspaceId))
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/evidence") {
    readExact(req, res, ["workspaceId", "expectedRevision", "requestId"], [], (body) => {
      const appended = appendLaterEvidence(WORKSPACES, body.workspaceId, body.expectedRevision, body.requestId)
      if (!appended.ok || !appended.outDir) {
        sendJson(res, statusFor(appended), { ok: false, errors: appended.errors, revision: appended.revision })
        return
      }
      const packed = packWorkspace(appended, appended.workspaceId)
      sendJson(res, 200, { ...packed, idempotent: appended.idempotent === true, revision: appended.revision || packed.revision })
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/profiles") {
    readExact(req, res, ["workspaceId", "expectedRevision", "profileId", "requestId"], [], (body) => {
      const attached = attachProfile(WORKSPACES, body.workspaceId, body.profileId, body.expectedRevision, body.requestId)
      if (!attached.ok || !attached.outDir) {
        sendJson(res, statusFor(attached), { ok: false, errors: attached.errors, revision: attached.revision })
        return
      }
      sendJson(res, 200, packWorkspace(attached, attached.workspaceId))
    })
    return
  }
  if (req.method === "GET" && pathname === "/api/report") {
    const url = new URL(req.url || "/", "http://127.0.0.1")
    const opened = readSavedReport(WORKSPACES, url.searchParams.get("workspaceId") || "", url.searchParams.get("reportId") || "")
    sendJson(res, opened.ok ? 200 : 404, opened)
    return
  }
  if (req.method === "GET" && pathname === "/api/report/export") {
    const url = new URL(req.url || "/", "http://127.0.0.1")
    const reportId = url.searchParams.get("reportId") || ""
    const opened = readSavedReport(WORKSPACES, url.searchParams.get("workspaceId") || "", reportId)
    if (!opened.ok) {
      sendJson(res, 404, { ok: false, errors: opened.errors })
      return
    }
    sendDownload(res, opened.reportId, opened.content)
    return
  }
  if (req.method === "POST" && pathname === "/api/report") {
    readExact(req, res, ["workspaceId", "expectedRevision", "requestId", "reportType", "cutoff"], [], (body) => {
      const generated = generateReport(WORKSPACES, body.workspaceId, {
        expectedRevision: body.expectedRevision,
        requestId: body.requestId,
        reportType: body.reportType,
        cutoff: body.cutoff,
      })
      sendJson(res, generated.ok ? 200 : statusFor(generated), generated)
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/desk") {
    readExact(req, res, ["workspaceId", "expectedRevision", "requestId", "command", "actorRole", "targetType", "targetId", "text", "evidenceIds", "status", "dueAt"], [], (body) => {
      if (!Array.isArray(body.evidenceIds) || typeof body.targetId !== "string" || typeof body.text !== "string") {
        sendJson(res, 400, { ok: false, errors: ["desk target is invalid"] })
        return
      }
      const recorded = submitDesk(WORKSPACES, body.workspaceId, {
        expectedRevision: body.expectedRevision,
        requestId: body.requestId,
        command: body.command,
        actorRole: body.actorRole,
        targetType: body.targetType,
        targetId: body.targetId,
        text: body.text,
        evidenceIds: body.evidenceIds,
        status: typeof body.status === "string" ? body.status : "",
        dueAt: typeof body.dueAt === "string" ? body.dueAt : null,
      })
      const preview = recorded.ok ? previewActivities(WORKSPACES, body.workspaceId) : null
      sendJson(res, recorded.ok ? 200 : statusFor(recorded), {
        ok: recorded.ok,
        errors: recorded.errors,
        workspaceId: recorded.workspaceId,
        revision: recorded.revision,
        deskId: recorded.deskId,
        requestId: recorded.requestId,
        fictionalAt: recorded.fictionalAt,
        receivedAt: recorded.receivedAt,
        idempotent: recorded.idempotent,
        desk: preview && preview.desk,
      })
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/acts") {
    readExact(req, res, ["workspaceId", "expectedRevision", "requestId", "action", "actorRole", "evidenceIds", "targetType", "targetId"], ["satisfactionOutcome"], (body) => {
      if (!Array.isArray(body.evidenceIds) || (body.targetId !== null && typeof body.targetId !== "string")) {
        sendJson(res, 400, { ok: false, errors: ["act target is invalid"] })
        return
      }
      const recorded = submitAct(WORKSPACES, body.workspaceId, {
        expectedRevision: body.expectedRevision,
        requestId: body.requestId,
        action: body.action,
        actorRole: body.actorRole,
        evidenceIds: body.evidenceIds,
        targetType: body.targetType,
        targetId: body.targetId,
        satisfactionOutcome: body.satisfactionOutcome,
      })
      const status = recorded.actId ? 200 : statusFor(recorded)
      const packed = recorded.ok && recorded.outDir ? packWorkspace(recorded, recorded.workspaceId) : { ok: false, errors: recorded.errors, workspaceId: body.workspaceId, revision: recorded.revision }
      sendJson(res, status, {
        ...packed,
        ok: Boolean(recorded.actId) || recorded.ok,
        actId: recorded.actId,
        outcome: recorded.outcome,
        refusalReason: recorded.refusalReason,
        requestId: recorded.requestId,
        fictionalAt: recorded.fictionalAt,
        receivedAt: recorded.receivedAt,
        idempotent: recorded.idempotent,
        revision: recorded.revision || packed.revision,
      })
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/integrations/mode") {
    readExact(req, res, ["providerId", "mode"], [], (body) => {
      if (typeof body.providerId !== "string" || typeof body.mode !== "string") {
        sendJson(res, 400, { ok: false, errors: ["provider mode is invalid"] })
        return
      }
      const result = configureProvider(WORKSPACES, body.providerId, body.mode)
      sendJson(res, result.ok ? 200 : 403, result)
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/integrations/disable") {
    readExact(req, res, ["providerId"], [], (body) => {
      if (typeof body.providerId !== "string") {
        sendJson(res, 400, { ok: false, errors: ["provider is invalid"] })
        return
      }
      sendJson(res, 200, disableProvider(WORKSPACES, body.providerId))
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/integrations/sync") {
    readExact(req, res, ["workspaceId", "providerId", "requestId"], ["partial"], (body) => {
      if (typeof body.workspaceId !== "string" || typeof body.providerId !== "string" || typeof body.requestId !== "string" || (body.partial !== undefined && typeof body.partial !== "boolean")) {
        sendJson(res, 400, { ok: false, errors: ["sync request is invalid"] })
        return
      }
      const context = workspaceContext(body.workspaceId)
      if (!context.ok) {
        sendJson(res, 422, context)
        return
      }
      const asOf = new Date().toISOString()
      const queued = enqueueSync(WORKSPACES, {
        providerId: body.providerId,
        workspaceId: body.workspaceId,
        agencyId: context.agencyId,
        identityConfirmed: context.identityConfirmed,
        requestId: body.requestId,
        partial: body.partial === true,
        asOf,
      })
      if (!queued.ok) {
        sendJson(res, 403, queued)
        return
      }
      runDueJobs(WORKSPACES, asOf)
      const view = integrationView(WORKSPACES, asOf)
      sendJson(res, 200, { ok: true, job: view.jobs.filter((item) => item.requestId === body.requestId)[0] || queued.job, interventions: view.interventions, liveConnected: false })
    })
    return
  }
  if (req.method === "POST" && pathname === "/api/jobs/cancel") {
    readExact(req, res, ["jobId"], [], (body) => {
      if (typeof body.jobId !== "string") {
        sendJson(res, 400, { ok: false, errors: ["job id is invalid"] })
        return
      }
      const result = cancelJob(WORKSPACES, body.jobId)
      sendJson(res, result.ok ? 200 : 409, result)
    })
    return
  }
  send(res, 404, "not found")
}

function workspaceContext(workspaceId) {
  if (!/^ws-[a-f0-9]{16}$/.test(workspaceId)) return { ok: false, errors: ["workspace id is invalid"] }
  const preview = previewActivities(WORKSPACES, workspaceId)
  if (!preview.ok || !preview.state) return { ok: false, errors: preview.errors && preview.errors.length ? preview.errors : ["workspace is unavailable"] }
  const file = path.join(WORKSPACES, workspaceId, "workspace.json")
  const journal = JSON.parse(fs.readFileSync(file, "utf8"))
  const lifecycle = preview.state.lifecycle || {}
  return { ok: true, errors: [], agencyId: typeof journal.agencyId === "string" ? journal.agencyId : "", identityConfirmed: lifecycle.identity === "completed" }
}

function statusFor(result) {
  const text = (result.errors || []).join(" ")
  if (/revision conflict|request id was already used/.test(text)) return 409
  return 422
}

function scrubPreview(preview) {
  const body = JSON.stringify(preview)
  if (preview && preview.decisions && preview.decisions.some((item) => item.action === "identity_confirmation" && item.outcome === "applied" && item.replay)) return preview
  if (body.indexOf("SF-") === -1 && body.indexOf("JIRA-") === -1) return preview
  return {
    ok: preview.ok,
    errors: preview.errors,
    workspaceId: preview.workspaceId,
    revision: preview.revision,
    profileReady: preview.profileReady,
    handoffGenerated: preview.handoffGenerated,
    activities: preview.activities,
    decisions: preview.decisions,
    state: { stoppingPoint: preview.state && preview.state.stoppingPoint },
    files: {},
  }
}

function readExact(req, res, required, optional, done) {
  const type = String(req.headers["content-type"] || "")
  if (type.indexOf("application/json") !== 0) {
    sendJson(res, 415, { ok: false, errors: ["content type must be application/json"] })
    return
  }
  readBody(req).then((raw) => {
    let body = null
    try {
      body = JSON.parse(raw)
    } catch (error) {
      sendJson(res, 400, { ok: false, errors: ["malformed JSON"] })
      return
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, errors: ["request fields are not allowed"] })
      return
    }
    const keys = Object.keys(body)
    for (const key of keys) {
      if (required.indexOf(key) === -1 && optional.indexOf(key) === -1) {
        sendJson(res, 400, { ok: false, errors: ["request fields are not allowed"] })
        return
      }
    }
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) {
        sendJson(res, 400, { ok: false, errors: ["request fields are not allowed"] })
        return
      }
    }
    done(body)
  }).catch((error) => {
    if (!res.headersSent) sendJson(res, error.status || 400, { ok: false, errors: [error.message || "request rejected"] })
  })
}

function readJson(req, res, keys, done) {
  const type = String(req.headers["content-type"] || "")
  if (type.indexOf("application/json") !== 0) {
    sendJson(res, 415, { ok: false, errors: ["content type must be application/json"] })
    return
  }
  readBody(req).then((raw) => {
    let body = null
    try {
      body = JSON.parse(raw)
    } catch (error) {
      sendJson(res, 400, { ok: false, errors: ["malformed JSON"] })
      return
    }
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== keys.length) {
      sendJson(res, 400, { ok: false, errors: ["request fields are not allowed"] })
      return
    }
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) {
        sendJson(res, 400, { ok: false, errors: ["request fields are not allowed"] })
        return
      }
    }
    done(body)
  }).catch((error) => {
    if (!res.headersSent) sendJson(res, error.status || 400, { ok: false, errors: [error.message || "request rejected"] })
  })
}

function packWorkspace(result, id) {
  const statePath = path.join(result.outDir, "state.json")
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"))
  const files = {}
  for (const name of result.files) {
    if (!REPORTS.has(name)) continue
    const full = path.resolve(result.outDir, name)
    if (path.relative(result.outDir, full) !== name) continue
    files[name] = fs.readFileSync(full, "utf8")
  }
  return {
    ok: true,
    scenarioId: id,
    runId: state.runId,
    stoppingPoint: state.stoppingPoint,
    recommendation: state.recommendation,
    actionIds: state.actionIds,
    sourceMinimum: state.sourceMinimum,
    simulatedMinimum: state.simulatedMinimum,
    fictional: state.fictional === true,
    state,
    files,
    workspaceId: result.workspaceId,
    agencyId: result.agencyId,
    fixtureId: result.fixtureId,
    mode: result.mode,
    revision: result.revision,
    reportSnapshots: result.reportSnapshots,
    workspaceSaved: true,
    resumed: false,
    recomputed: true,
  }
}

function createDemoServer() {
  return http.createServer(handle)
}

function listen() {
  assertNodeVersion()
  if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) throw new Error("invalid port")
  const server = createDemoServer()
  if (process.env.SENTINEL_BACKGROUND !== "0") {
    setInterval(() => {
      try {
        runDueJobs(WORKSPACES, new Date().toISOString())
      } catch (error) {
        process.stderr.write("background job tick failed\n")
      }
    }, 15000)
  }
  server.listen(PORT, HOST, () => {
    const address = server.address()
    process.stdout.write("listening http://127.0.0.1:" + address.port + "/\n")
  })
  return server
}

if (require.main === module) listen()

module.exports = { createDemoServer, listen, SCENARIOS, HOST }
