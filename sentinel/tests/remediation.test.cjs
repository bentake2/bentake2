const assert = require("assert")
const { spawn } = require("child_process")
const fs = require("fs")
const http = require("http")
const os = require("os")
const path = require("path")
const { test, before, after } = require("node:test")
const { createWorkspace, resumeWorkspace, saveNewSnapshot, saveSnapshot } = require("../dist/workspace.js")

const root = path.join(__dirname, "..")
const fixture = path.join(root, "fixtures", "ecpd")
const operationalWorkspaces = path.join(root, "workspaces")
const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p1r-http-"))
let child = null
let port = 0
let csrfToken = ""

function freshRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-p1r-"))
}

function stateOf(result) {
  return JSON.parse(fs.readFileSync(path.join(result.outDir, "state.json"), "utf8"))
}

function journalOf(dir, id) {
  return JSON.parse(fs.readFileSync(path.join(dir, id, "workspace.json"), "utf8"))
}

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

async function token() {
  if (!csrfToken) {
    const listed = await request("GET", "/api/scenarios")
    csrfToken = JSON.parse(listed.body).csrfToken
  }
  return csrfToken
}

async function post(urlPath, payload, headers) {
  const csrf = await token()
  return request("POST", urlPath, JSON.stringify(payload), Object.assign({
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:" + port,
    "X-Sentinel-CSRF": csrf,
  }, headers || {}))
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

test("P1-R01 and P1-R02 two workspaces for one agency stay independent", () => {
  const dir = freshRoot()
  const first = createWorkspace(dir, "ecpd")
  const second = createWorkspace(dir, "ecpd")
  assert.equal(first.ok, true, first.errors.join(";"))
  assert.equal(second.ok, true, second.errors.join(";"))
  assert.notEqual(first.workspaceId, second.workspaceId)
  assert.match(first.workspaceId, /^ws-[a-f0-9]{16}$/)
  assert.match(second.workspaceId, /^ws-[a-f0-9]{16}$/)
  assert.equal(first.agencyId, "ecpd")
  assert.equal(second.agencyId, "ecpd")
  assert.equal(first.fixtureId, "preliminary")
  assert.notEqual(first.workspaceId, first.agencyId)
  assert.notEqual(first.workspaceId, first.fixtureId)
  const before = fs.readFileSync(path.join(dir, first.workspaceId, "workspace.json"), "utf8")
  const again = createWorkspace(dir, "ecpd")
  assert.equal(again.ok, true, again.errors.join(";"))
  assert.equal(fs.readFileSync(path.join(dir, first.workspaceId, "workspace.json"), "utf8"), before)
  assert.equal(fs.existsSync(path.join(dir, second.workspaceId, "workspace.json")), true)
  const state = stateOf(first)
  assert.equal(state.stoppingPoint, "preliminary_coordination")
  assert.equal(state.lifecycle.activation, "pending")
  assert.equal(state.lifecycle.identity, "pending")
  assert.equal(state.lifecycle.formal, "pending")
  assert.equal(state.lifecycle.closure, "pending")
  assert.equal(state.lifecycle.standing, "pending")
  const snapshot = journalOf(dir, first.workspaceId).events.find((event) => event.kind === "source_snapshot")
  assert.deepEqual(snapshot.files["acts.json"].acts, [])
  assert.equal(snapshot.files["identity.json"].candidates[0].relationship.state, "unknown")
  assert.match(snapshot.files["conversation.json"].messages[0].text, /not identity confirmation/)
  const resumed = resumeWorkspace(dir, first.workspaceId, path.join(dir, "out"), "resume-new")
  assert.equal(resumed.ok, true, resumed.errors.join(";"))
  assert.equal(resumed.recomputed, true)
  assert.equal(stateOf(resumed).stoppingPoint, "preliminary_coordination")
  assert.equal(stateOf(resumed).lifecycle.activation, "pending")
})

test("P1-R02 a repeated scenario save does not reuse the fixture id", () => {
  const dir = freshRoot()
  const first = saveNewSnapshot(dir, path.join(root, "fixtures", "ecpd-full"))
  const second = saveNewSnapshot(dir, path.join(root, "fixtures", "ecpd-full"))
  assert.equal(first.ok, true, first.errors.join(";"))
  assert.equal(second.ok, true, second.errors.join(";"))
  assert.notEqual(first.workspaceId, "ecpd-full")
  assert.notEqual(second.workspaceId, "ecpd-full")
  assert.notEqual(first.workspaceId, second.workspaceId)
  assert.equal(first.fixtureId, "ecpd-full")
  assert.equal(second.fixtureId, "ecpd-full")
  assert.equal(first.agencyId, "ecpd")
  assert.equal(journalOf(dir, first.workspaceId).events[0].kind, "source_snapshot")
  assert.equal(fs.existsSync(path.join(dir, "ecpd-full", "workspace.json")), false)
})

test("P1-R03 duplicate events, revision conflicts, and unsupported schemas stay rejected", () => {
  const dir = freshRoot()
  const saved = saveSnapshot(dir, "ecpd", fixture)
  assert.equal(saved.ok, true, saved.errors.join(";"))
  const file = path.join(dir, "ecpd", "workspace.json")
  const original = fs.readFileSync(file, "utf8")
  const duplicate = JSON.parse(original)
  duplicate.events.push(Object.assign({}, duplicate.events[0], { seq: duplicate.events.length + 1 }))
  fs.writeFileSync(file, JSON.stringify(duplicate))
  fs.writeFileSync(file + ".bak", JSON.stringify(duplicate))
  const rejected = resumeWorkspace(dir, "ecpd", path.join(dir, "out-dup"), "resume-dup")
  assert.equal(rejected.ok, false)
  assert.match(rejected.errors.join(" "), /duplicate workspace event/)
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).events.length, 2)

  fs.writeFileSync(file, original)
  fs.writeFileSync(file + ".bak", original)
  const next = saveSnapshot(dir, "ecpd", fixture, saved.revision)
  assert.equal(next.ok, true, next.errors.join(";"))
  const conflict = saveSnapshot(dir, "ecpd", fixture, saved.revision)
  assert.equal(conflict.ok, false)
  assert.match(conflict.errors.join(" "), /revision conflict/)
  assert.equal(journalOf(dir, "ecpd").revision, next.revision)

  const unsupported = journalOf(dir, "ecpd")
  unsupported.schema = "sentinel.workspace.v9"
  fs.writeFileSync(file, JSON.stringify(unsupported))
  fs.writeFileSync(file + ".bak", JSON.stringify(unsupported))
  const schema = resumeWorkspace(dir, "ecpd", path.join(dir, "out-schema"), "resume-schema")
  assert.equal(schema.ok, false)
  assert.match(schema.errors.join(" "), /schema is invalid/)
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).schema, "sentinel.workspace.v9")
})

test("P1-R03 overlapping writes keep both snapshots and a torn file is recovered", async () => {
  const dir = freshRoot()
  function once() {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["-e",
        "const r=require(" + JSON.stringify(path.join(root, "dist/workspace.js")) + ");" +
        "process.stdout.write(JSON.stringify(r.saveSnapshot(" + JSON.stringify(dir) + "," + JSON.stringify("shared") + "," + JSON.stringify(fixture) + ")))",
      ])
      let out = ""
      let err = ""
      child.stdout.on("data", (buf) => { out += buf })
      child.stderr.on("data", (buf) => { err += buf })
      child.on("exit", (code) => code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err || out || String(code))))
    })
  }
  const both = await Promise.all([once(), once()])
  assert.equal(both[0].ok, true, both[0].errors.join(";"))
  assert.equal(both[1].ok, true, both[1].errors.join(";"))
  const events = journalOf(dir, "shared").events.filter((event) => event.kind === "source_snapshot")
  assert.equal(events.length, 2)
  assert.notEqual(events[0].eventId, events[1].eventId)

  const file = path.join(dir, "shared", "workspace.json")
  const torn = "{ this is not json"
  fs.writeFileSync(file, torn)
  const resumed = resumeWorkspace(dir, "shared", path.join(dir, "out-torn"), "resume-torn")
  assert.equal(resumed.ok, true, resumed.errors.join(";"))
  assert.equal(fs.readFileSync(file + ".partial", "utf8"), torn)
  assert.equal(journalOf(dir, "shared").events.some((event) => event.kind === "resume_recorded"), true)
})

test("P1-R04 a stored report snapshot is kept and is not the recomputed assessment", () => {
  const dir = freshRoot()
  const saved = saveSnapshot(dir, "ecpd", fixture)
  assert.equal(saved.ok, true, saved.errors.join(";"))
  const first = resumeWorkspace(dir, "ecpd", path.join(dir, "out-1"), "resume-1")
  assert.equal(first.ok, true, first.errors.join(";"))
  const before = journalOf(dir, "ecpd")
  const stored = before.events.filter((event) => event.kind === "report_snapshot")
  assert.equal(stored.length, 1)
  assert.equal(stored[0].authoritative, false)
  assert.equal(stored[0].derived, true)
  assert.equal(stored[0].cutoffs.closureAssessmentAsOf, before.events[0].files["clock.json"].closureAssessmentAsOf)
  stored[0].files["activation.md"] = "PRERECORDED APPROVAL"
  fs.writeFileSync(path.join(dir, "ecpd", "workspace.json"), JSON.stringify(before))
  const second = resumeWorkspace(dir, "ecpd", path.join(dir, "out-2"), "resume-2")
  assert.equal(second.ok, true, second.errors.join(";"))
  assert.equal(stateOf(second).operationalAssessment, "not_supported")
  assert.doesNotMatch(fs.readFileSync(path.join(second.outDir, "activation.md"), "utf8"), /PRERECORDED APPROVAL/)
  const after = journalOf(dir, "ecpd")
  const kept = after.events.find((event) => event.eventId === stored[0].eventId)
  assert.equal(kept.files["activation.md"], "PRERECORDED APPROVAL")
  assert.equal(kept.cutoffs.closureAssessmentAsOf, stored[0].cutoffs.closureAssessmentAsOf)
  assert.equal(after.events.filter((event) => event.kind === "report_snapshot").length, 2)
})

test("P1-R05 writes reject a bad host, origin, token, oversized body, and client state", async () => {
  const created = await post("/api/workspaces", { agencyId: "ecpd" })
  assert.equal(created.status, 200, created.body)
  const first = JSON.parse(created.body)
  assert.equal(first.stoppingPoint, "preliminary_coordination")
  assert.match(first.workspaceId, /^ws-/)

  const missingOrigin = await request("POST", "/api/workspaces", JSON.stringify({ agencyId: "npfa" }), {
    "Content-Type": "application/json",
    "X-Sentinel-CSRF": await token(),
  })
  assert.equal(missingOrigin.status, 403)
  assert.match(missingOrigin.body, /origin is required/)
  const badOrigin = await post("/api/workspaces", { agencyId: "npfa" }, { Origin: "http://127.0.0.1:1" })
  assert.equal(badOrigin.status, 403)
  assert.match(badOrigin.body, /origin is not allowed/)
  const missingToken = await request("POST", "/api/workspaces", JSON.stringify({ agencyId: "npfa" }), {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:" + port,
  })
  assert.equal(missingToken.status, 403)
  assert.match(missingToken.body, /csrf token is required/)
  const badToken = await post("/api/workspaces", { agencyId: "npfa" }, { "X-Sentinel-CSRF": "not-the-token" })
  assert.equal(badToken.status, 403)
  assert.match(badToken.body, /csrf token is invalid/)
  const badHost = await request("POST", "/api/workspaces", JSON.stringify({ agencyId: "npfa" }), {
    Host: "evil.example",
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:" + port,
    "X-Sentinel-CSRF": await token(),
  })
  assert.equal(badHost.status, 403)

  const oversized = await post("/api/workspaces", { agencyId: "ecpd", padding: "x".repeat(3000) })
  assert.equal(oversized.status, 413)
  const supplied = await post("/api/workspaces", { agencyId: "ecpd", stoppingPoint: "standing_recorded_simulated", operationalAssessment: "supported" })
  assert.equal(supplied.status, 400)
  assert.match(supplied.body, /not allowed/)
  const listed = JSON.parse((await request("GET", "/api/workspaces")).body)
  assert.equal(listed.workspaces.filter((item) => item.agencyId === "npfa").length, 0)
  assert.equal(fs.existsSync(path.join(workspaceRoot, first.workspaceId, "workspace.json")), true)
  assert.equal(fs.existsSync(path.join(operationalWorkspaces, first.workspaceId, "workspace.json")), false)
  for (const item of listed.workspaces) {
    assert.equal(fs.existsSync(path.join(workspaceRoot, item.workspaceId, "workspace.json")), true)
    assert.equal(fs.existsSync(path.join(operationalWorkspaces, item.workspaceId, "workspace.json")), false)
  }
  const reopened = await post("/api/resume", { workspaceId: first.workspaceId })
  assert.equal(reopened.status, 200, reopened.body)
  assert.equal(JSON.parse(reopened.body).state.lifecycle.activation, "pending")
})

test("P1-R05 a symlink cannot leave the workspace root or the fixture root", () => {
  const dir = freshRoot()
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-outside-"))
  fs.symlinkSync(outside, path.join(dir, "linked"))
  const escaped = saveSnapshot(dir, "linked", fixture)
  assert.equal(escaped.ok, false)
  assert.match(escaped.errors.join(" "), /escapes/)
  assert.equal(fs.readdirSync(outside).length, 0)

  const link = path.join(dir, "fixture-link")
  fs.symlinkSync(fixture, link)
  const followed = saveSnapshot(dir, "from-link", link)
  assert.equal(followed.ok, false)
  assert.match(followed.errors.join(" "), /escapes/)

  const kept = createWorkspace(dir, "npfa")
  assert.equal(kept.ok, true, kept.errors.join(";"))
  const isolated = path.join(dir, kept.workspaceId, "workspace.json")
  const journal = JSON.parse(fs.readFileSync(isolated, "utf8"))
  journal.score = 1
  fs.writeFileSync(isolated, JSON.stringify(journal))
  fs.writeFileSync(isolated + ".bak", JSON.stringify(journal))
  const other = createWorkspace(dir, "npfa")
  assert.equal(other.ok, true, other.errors.join(";"))
  assert.equal(stateOf(other).lifecycle.activation, "pending")
  const blocked = resumeWorkspace(dir, kept.workspaceId, path.join(dir, "out-blocked"), "resume-blocked")
  assert.equal(blocked.ok, false)
  assert.match(blocked.errors.join(" "), /not allowed/)
})
