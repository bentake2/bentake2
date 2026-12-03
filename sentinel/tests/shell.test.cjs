const assert = require("assert")
const { spawn } = require("child_process")
const fs = require("fs")
const http = require("http")
const path = require("path")
const { test, before, after } = require("node:test")
const view = require("../demo-ui/public/view.js")

const root = path.join(__dirname, "..")
const VIEWS = ["overview", "directory", "intelligence", "desk", "responsibilities", "sources", "lifecycle", "reports", "history", "integrations", "actions"]
let child = null
let port = 0
let csrfToken = ""

function request(method, urlPath, body, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      method,
      path: urlPath,
      headers: headers || {},
    }, (res) => {
      const chunks = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}

async function post(urlPath, payload) {
  if (!csrfToken) {
    const listed = await request("GET", "/api/scenarios")
    csrfToken = JSON.parse(listed.body).csrfToken
  }
  return request("POST", urlPath, JSON.stringify(payload), {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:" + port,
    "X-Sentinel-CSRF": csrfToken,
  })
}

before(async () => {
  child = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: "0", SENTINEL_WORKSPACES: fs.mkdtempSync(path.join(require("os").tmpdir(), "sentinel-p7-")) },
    stdio: ["ignore", "pipe", "pipe"],
  })
  port = await new Promise((resolve, reject) => {
    let text = ""
    const timer = setTimeout(() => reject(new Error("server did not listen: " + text)), 8000)
    child.stdout.on("data", (buf) => {
      text += buf.toString()
      const match = text.match(/listening http:\/\/127\.0\.0\.1:(\d+)\//)
      if (match) {
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    })
    child.stderr.on("data", (buf) => { text += buf.toString() })
    child.on("exit", (code) => {
      clearTimeout(timer)
      reject(new Error("server exited " + code + " " + text))
    })
  })
})

after(() => {
  if (child) child.kill()
})

test("the shell exposes the dedicated operational views", () => {
  assert.deepEqual(view.APP_VIEWS.map((item) => item.id), VIEWS)
  const page = fs.readFileSync(path.join(root, "demo-ui", "public", "index.html"), "utf8")
  for (const id of VIEWS) assert.match(page, new RegExp('id="view-' + id + '"'))
  assert.match(page, /id="view-directory"/)
  assert.doesNotMatch(page, /id="lifecycle"/)
  assert.match(page, /Fictional data/)
  assert.match(page, /Gate 2/)
  const script = fs.readFileSync(path.join(root, "demo-ui", "public", "app.js"), "utf8")
  const showView = script.slice(script.indexOf("function showView"), script.indexOf("function renderNav"))
  assert.match(showView, /sectionId = id/)
  assert.doesNotMatch(showView, /payload = null/)
  assert.doesNotMatch(showView, /replaceChildren/)
  assert.equal(script.includes("innerHTML"), false)
  assert.equal(script.includes("composeSavedReport"), false)
  assert.match(script, /Open workspace/)
  assert.match(script, /This is not a formal escalation count/)
  assert.match(script, /A completed task is not a resolved concern/)
  assert.match(script, /read-only demonstration/)
  assert.match(script, /\/api\/report\/export\?/)
})

test("directory search and sort stay in the presentation helper", () => {
  const rows = [
    { workspaceId: "ws-b", agencyId: "npfa", fixtureId: "preliminary", mode: "coordination", revision: "rev-2", lastActivity: "created one", createdAt: "2026-11-02T10:00:00-05:00" },
    { workspaceId: "ws-a", agencyId: "ecpd", fixtureId: "ecpd", mode: "scenario", revision: "rev-9", lastActivity: "created two", createdAt: "2026-11-03T10:00:00-05:00" },
  ]
  assert.deepEqual(view.filterDirectory(rows, "npfa", "all").map((row) => row.workspaceId), ["ws-b"])
  assert.deepEqual(view.filterDirectory(rows, "", "scenario").map((row) => row.workspaceId), ["ws-a"])
  assert.deepEqual(view.filterDirectory(rows, "missing", "all"), [])
  assert.deepEqual(view.sortDirectory(rows, "agency").map((row) => row.workspaceId), ["ws-a", "ws-b"])
  assert.deepEqual(view.sortDirectory(rows, "recent").map((row) => row.workspaceId), ["ws-a", "ws-b"])
})

test("saved workspaces expose revision and activity without counting them as history", async () => {
  const page = await request("GET", "/")
  assert.equal(page.status, 200)
  assert.match(page.body, /id="view-reports"/)
  const created = await post("/api/workspaces", { agencyId: "ecpd" })
  assert.equal(created.status, 200, created.body)
  const listed = await request("GET", "/api/workspaces")
  const body = JSON.parse(listed.body)
  const row = body.workspaces.filter((item) => item.mode === "coordination")[0]
  assert.ok(row)
  assert.match(row.revision, /^rev-/)
  assert.match(row.lastActivity, /created /)
  assert.equal(row.available, true)
  const scenario = await post("/api/run", { scenarioId: "ecpd" })
  const saved = JSON.parse(scenario.body)
  const desk = await post("/api/desk", {
    workspaceId: saved.workspaceId,
    expectedRevision: "rev-1",
    requestId: "req-aaaaaaaaaaaaaaaa",
    command: "note",
    actorRole: "technical_support",
    targetType: "workspace",
    targetId: saved.workspaceId,
    text: "not allowed",
    evidenceIds: [],
    status: "",
    dueAt: null,
  })
  assert.notEqual(desk.status, 200)
  assert.match(desk.body, /scenario demonstrations do not take operational records/)
  const report = await post("/api/report", {
    workspaceId: saved.workspaceId,
    expectedRevision: "rev-1",
    requestId: "req-bbbbbbbbbbbbbbbb",
    reportType: "executive",
    cutoff: "2026-11-02T11:20:00-05:00",
  })
  assert.notEqual(report.status, 200)
  assert.match(report.body, /scenario demonstrations do not generate saved reports/)
})
