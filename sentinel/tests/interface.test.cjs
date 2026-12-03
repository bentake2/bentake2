const assert = require("assert")
const { spawn, execFileSync } = require("child_process")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { test, before, after } = require("node:test")
const view = require("../demo-ui/public/view.js")

const root = path.join(__dirname, "..")
const operationalWorkspaces = path.join(root, "workspaces")
const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-ui-http-"))
let child = null
let port = 0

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
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }))
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}

let csrfToken = ""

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

async function runScenario(id) {
  const response = await post("/api/run", { scenarioId: id })
  assert.equal(response.status, 200, response.body)
  return JSON.parse(response.body)
}

before(async () => {
  child = spawn(process.execPath, ["demo-ui/server.cjs"], {
    cwd: root,
    env: { ...process.env, SENTINEL_PORT: "0", SENTINEL_WORKSPACES: workspaceRoot },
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

test("UI scenarios are the seven fictional demonstrations", async () => {
  const response = await request("GET", "/api/scenarios")
  assert.equal(response.status, 200)
  const body = JSON.parse(response.body)
  assert.deepEqual(body.scenarios.map((item) => item.id), [
    "ecpd-full",
    "ecpd-restored",
    "ecpd",
    "ecpd-no-acts",
    "ecpd-identity-only",
    "ambiguous",
    "npfa",
    "ecpd-plan",
  ])
})

test("UI rejects unknown scenarios, traversal, and extra fields", async () => {
  for (const id of ["../ecpd", "ecpd/../../etc", "ecpd-restored/../../../etc/passwd", "not-a-scenario", ""]) {
    const response = await post("/api/run", { scenarioId: id })
    assert.equal(response.status, 400, id)
  }
  const extra = await post("/api/run", { scenarioId: "ecpd", fixtureDir: "/tmp" })
  assert.equal(extra.status, 400)
  const escaped = await request("GET", "/..%2F..%2Fpackage.json")
  assert.equal(escaped.status, 400)
  const outside = await request("GET", "/app.js/../../src/engine.ts")
  assert.notEqual(outside.status, 200)
})

test("UI server is loopback only and does not expose engine paths", async () => {
  const page = await request("GET", "/")
  assert.equal(page.status, 200)
  assert.match(page.headers["content-security-policy"], /default-src 'none'/)
  const wrongHost = await request("GET", "/", null, { Host: "evil.example" })
  assert.equal(wrongHost.status, 403)
  const source = fs.readFileSync(path.join(root, "demo-ui", "server.cjs"), "utf8")
  assert.match(source, /const HOST = "127\.0\.0\.1"/)
  assert.match(source, /server\.listen\(PORT, HOST/)
  assert.doesNotMatch(source, /installOfflineGuard/)
  assert.doesNotMatch(source, /0\.0\.0\.0/)
})

test("UI assets do not call external hosts or playbook rules", () => {
  const files = ["server.cjs", "public/index.html", "public/app.css", "public/app.js", "public/view.js"]
  const text = files.map((name) => fs.readFileSync(path.join(root, "demo-ui", name), "utf8")).join("\n")
  assert.equal(text.match(/https?:\/\/(?!127\.0\.0\.1)/), null)
  assert.doesNotMatch(text, /generateActions|recommendationLine|evaluateConditions|RULE-A-|QS-FICTION/)
  assert.doesNotMatch(fs.readFileSync(path.join(root, "demo-ui", "public", "index.html"), "utf8"), /<script(?! src=)/)
})

test("UI case rows keep impact text that contains the word troubleshooting", () => {
  const rows = view.parseCases("- SF-ECPD-07 owner technical_support impact Body-camera battery replacements have no troubleshooting note. troubleshooting empty scope in_escalation\n")
  assert.equal(rows.length, 1)
  assert.equal(rows[0].troubleshooting, "empty")
  assert.equal(rows[0].impact, "Body-camera battery replacements have no troubleshooting note.")
  assert.equal(rows[0].scope, "in_escalation")
})

test("UI rendering keeps report text inert", () => {
  const created = []
  const doc = {
    createElement(tag) {
      const node = {
        tag,
        className: "",
        text: "",
        children: [],
        set textContent(value) { this.text = String(value) },
        get textContent() { return this.text },
        appendChild(child) { this.children.push(child); return child },
        replaceChildren() { this.children = [] },
      }
      created.push(node)
      return node
    },
  }
  const parent = doc.createElement("div")
  const hostile = "# Title\n\n<script>alert(1)</script>\n\n<img src=\"http://evil.example/a.png\">\n\n- [click](http://evil.example)\n"
  view.paintReport(parent, hostile, doc)
  assert.equal(created.some((node) => node.tag === "script" || node.tag === "img" || node.tag === "a"), false)
  const texts = created.map((node) => node.text).join("\n")
  assert.match(texts, /<script>alert\(1\)<\/script>/)
  assert.match(texts, /http:\/\/evil\.example/)
})

test("UI restored and unrestored runs match the CLI and differ", async () => {
  const restored = await runScenario("ecpd-restored")
  const unrestored = await runScenario("ecpd")
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-ui-cli-"))
  execFileSync(process.execPath, ["dist/cli.js", "--fixture", "fixtures/ecpd-restored", "--out", out, "--run-id", "cli-restored"], { cwd: root })
  execFileSync(process.execPath, ["dist/cli.js", "--fixture", "fixtures/ecpd", "--out", out, "--run-id", "cli-ecpd"], { cwd: root })
  assert.match(restored.workspaceId, /^ws-/)
  assert.equal(fs.existsSync(path.join(workspaceRoot, restored.workspaceId, "workspace.json")), true)
  assert.equal(fs.existsSync(path.join(operationalWorkspaces, restored.workspaceId, "workspace.json")), false)
  assert.equal(restored.files["standing.md"], fs.readFileSync(path.join(out, "cli-restored", "standing.md"), "utf8"))
  assert.equal(unrestored.files["closure-report.md"], fs.readFileSync(path.join(out, "cli-ecpd", "closure-report.md"), "utf8"))
  assert.equal(restored.outDir, undefined)
  const restoredSummary = view.summarize(restored)
  const unrestoredSummary = view.summarize(unrestored)
  assert.equal(restored.stoppingPoint, "closure_blocked_simulated")
  assert.equal(unrestored.stoppingPoint, "closure_blocked_simulated")
  assert.equal(restoredSummary.standingDecision, "not supported")
  assert.equal(unrestoredSummary.standingDecision, "not supported")
  assert.match(restoredSummary.openDefect, /resolution none/)
  assert.match(unrestoredSummary.standingLine, /Ordinary support is not sustainable/)
  assert.match(unrestoredSummary.standingLine, /not, by itself/)
  assert.equal(restoredSummary.actionCount, restored.actionIds.length)
  assert.ok(restoredSummary.escalationCases > 0)
  assert.ok(restoredSummary.quickWins > 0)
  assert.ok(restoredSummary.coreInvestigations > 0)
  assert.equal(restoredSummary.readiness, "no")
  assert.notEqual(restored.files["standing.md"], unrestored.files["standing.md"])
})

test("UI blocked runs omit later reports and name the stopping point", async () => {
  const quiet = await runScenario("ecpd-no-acts")
  const ambiguous = await runScenario("ambiguous")
  const identified = await runScenario("ecpd-identity-only")
  const planned = await runScenario("ecpd-plan")
  assert.equal(quiet.stoppingPoint, "preliminary_coordination")
  assert.equal(quiet.files["assessment.md"], undefined)
  assert.equal(quiet.files["closure-report.md"], undefined)
  assert.equal(quiet.files["standing.md"], undefined)
  assert.match(view.unavailable(quiet.stoppingPoint), /preliminary_coordination/)
  assert.equal(view.summarize(quiet).activated, "not activated")
  assert.equal(ambiguous.stoppingPoint, "blocked_identity")
  assert.equal(ambiguous.files["assessment.md"], undefined)
  assert.equal(identified.stoppingPoint, "qualification_drafted")
  assert.equal(identified.files["closure-report.md"], undefined)
  assert.notEqual(identified.actionIds.length, planned.actionIds.length)
  const sections = view.SECTIONS.map((item) => item.file).filter(Boolean)
  assert.equal(sections.indexOf("assessment.md") !== -1, true)
  assert.equal(sections.indexOf("standing.md") !== -1, true)
})
