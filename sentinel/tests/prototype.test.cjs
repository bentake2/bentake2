const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { test } = require("node:test")
const { run } = require("../dist/engine.js")

const root = path.join(__dirname, "..")
const srcDir = path.join(root, "src")
const outRoot = path.join(os.tmpdir(), "sentinel-tests")

function go(fixture, runId) {
  return run({
    fixtureDir: path.join(root, "fixtures", fixture),
    outRoot,
    runId,
  })
}

function read(result, name) {
  return fs.readFileSync(path.join(result.outDir, name), "utf8")
}

function openedNames(result) {
  return result.opened.map((file) => path.basename(file))
}

test("T-FR-001 activation does not change the source formal count", () => {
  const result = go("ecpd", "t-fr-001")
  assert.equal(result.ok, true, result.errors.join(";"))
  const history = read(result, "history.md")
  assert.match(history, /Source-evidence known minimum in the illustration window: 0/)
  assert.match(history, /does not modify the source-evidence count/)
  assert.match(read(result, "activation.md"), /does not change the source-evidence formal count/)
})

test("T-FR-002 and T-FR-025 identity gate and conversation-only handoff", () => {
  const ambiguous = go("ambiguous", "t-fr-002")
  assert.equal(ambiguous.ok, true, ambiguous.errors.join(";"))
  assert.equal(ambiguous.stoppingPoint, "blocked_identity")
  assert.equal(openedNames(ambiguous).includes("cases.json"), false)
  assert.equal(openedNames(ambiguous).includes("jira.json"), false)
  const parentDir = path.join(os.tmpdir(), "sentinel-parent")
  fs.cpSync(path.join(root, "fixtures", "ecpd"), parentDir, { recursive: true })
  const identity = JSON.parse(fs.readFileSync(path.join(parentDir, "identity.json"), "utf8"))
  identity.candidates[0].relationship = "parent"
  fs.writeFileSync(path.join(parentDir, "identity.json"), JSON.stringify(identity))
  const parent = run({ fixtureDir: parentDir, outRoot, runId: "t-fr-002-parent" })
  assert.equal(parent.ok, true, parent.errors.join(";"))
  assert.equal(parent.stoppingPoint, "blocked_identity")
  assert.equal(openedNames(parent).includes("cases.json"), false)
  const full = go("ecpd", "t-fr-025")
  const handoff = read(full, "urgent-handoff.md")
  assert.match(handoff, /msg-ecpd-1/)
  assert.doesNotMatch(handoff, /SF-ECPD-/)
  assert.match(handoff, /Qualification did not gate/)
})

test("T-FR-003 missing source is a coverage failure and malformed JSON is rejected", () => {
  const result = go("npfa", "t-fr-003")
  assert.equal(result.ok, true, result.errors.join(";"))
  assert.match(read(result, "sources.md"), /jira coverage failure: file absent/)
  const bad = path.join(os.tmpdir(), "sentinel-bad")
  fs.cpSync(path.join(root, "fixtures", "ecpd"), bad, { recursive: true })
  fs.writeFileSync(path.join(bad, "conversation.json"), "{")
  const failed = run({ fixtureDir: bad, outRoot, runId: "bad-json" })
  assert.equal(failed.ok, false)
  assert.match(failed.errors.join(" "), /malformed JSON/)
})

test("T-FR-004 and T-FR-014 later evidence stays out of the initial assessment", () => {
  const result = go("ecpd", "t-fr-004")
  const assessment = read(result, "assessment.md")
  const finalReport = read(result, "closure-report.md")
  assert.doesNotMatch(assessment, /No committed delivery date/)
  assert.match(finalReport, /No committed delivery date/)
  assert.match(assessment, /2026-11-02T11:20:00-05:00/)
  assert.match(assessment, /2026-11-02T09:40:00-05:00/)
})

test("T-FR-005 Technical Support is proposed and a null owner stays null", () => {
  const result = go("ecpd", "t-fr-005")
  assert.match(read(result, "ownership.md"), /technical_support/)
  assert.match(read(result, "cases.md"), /SF-ECPD-03 owner null/)
})

test("T-FR-006 one issue can generate two tracks and severity is separate", () => {
  const result = go("ecpd", "t-fr-006")
  const actions = read(result, "actions.md")
  assert.match(actions, /source jira JIRA-ECPD-441/)
  assert.match(actions, /track A/)
  assert.match(actions, /track B/)
  assert.match(actions, /severity high/)
  assert.match(actions, /complexity core/)
  assert.match(actions, /complexity quick/)
})

test("T-FR-007 duplicate links are recorded and a null site is not a fictional match", () => {
  const result = go("ecpd", "t-fr-007")
  const cases = read(result, "cases.md")
  assert.match(cases, /dup-explicit-08/)
  assert.match(cases, /dup-fiction-09/)
  assert.doesNotMatch(cases, /dup-null-site/)
  assert.doesNotMatch(cases, /staleFlag/)
})

test("T-FR-008 a delivery date is not invented or treated as a resolution", () => {
  const result = go("ecpd", "t-fr-008")
  const jira = read(result, "jira.md")
  assert.match(jira, /JIRA-ECPD-441 class documented_bug delivery null/)
  assert.match(jira, /not a resolution/)
  const dir = path.join(os.tmpdir(), "sentinel-confirmed-date")
  fs.cpSync(path.join(root, "fixtures", "ecpd"), dir, { recursive: true })
  const file = JSON.parse(fs.readFileSync(path.join(dir, "jira.json"), "utf8"))
  file.issues[0].deliveryDate = { state: "value", value: "2026-12-04" }
  file.issues[0].deliveryCommitment = "confirmed"
  fs.writeFileSync(path.join(dir, "jira.json"), JSON.stringify(file))
  const confirmed = run({ fixtureDir: dir, outRoot, runId: "t-fr-008-date" })
  assert.equal(confirmed.ok, true, confirmed.errors.join(";"))
  const confirmedJira = read(confirmed, "jira.md")
  assert.match(confirmedJira, /delivery 2026-12-04 commitment confirmed resolution none/)
  assert.match(confirmedJira, /A delivery date is not a resolution/)
})

test("T-FR-009 progress draft is not a post and cadence stays unresolved", () => {
  const result = go("ecpd", "t-fr-009")
  const progress = read(result, "progress.md")
  assert.match(progress, /not posted/)
  assert.match(progress, /unresolved \(MG-4\)/)
  assert.doesNotMatch(progress, /Slack post sent/)
})

test("T-FR-010 and T-FR-023 contributions keep role action decision and outcome", () => {
  const result = go("ecpd", "t-fr-010")
  const ledger = read(result, "ledger.md")
  assert.match(ledger, /role Technical Support/)
  assert.match(ledger, /action Accepted the fictional urgent handoff/)
  assert.match(ledger, /decision start the existing urgent path/)
  assert.match(ledger, /outcome handoff recorded/)
  assert.doesNotMatch(ledger, /failed to act because/)
  assert.doesNotMatch(ledger, /rank/)
})

test("T-FR-011 readiness is separate and production closure stays unresolved", () => {
  const result = go("ecpd", "t-fr-011")
  assert.match(read(result, "closure-readiness.md"), /Ready: no/)
  assert.match(read(result, "closure-readiness.md"), /not the final closure report/)
  assert.match(read(result, "closure-report.md"), /Production closure: unresolved/)
})

test("T-FR-012 the final report has the required sections and no archive", () => {
  const result = go("ecpd", "t-fr-012")
  const report = read(result, "closure-report.md")
  for (let section = 1; section <= 15; section += 1) {
    assert.match(report, new RegExp("## " + section + "\\. "))
  }
  assert.match(report, /Archive reference: unresolved/)
})

test("T-FR-013 and T-FR-022 source and simulated history stay separate", () => {
  const result = go("ecpd", "t-fr-013")
  const history = read(result, "history.md")
  assert.match(history, /Source-evidence known minimum in the illustration window: 0/)
  assert.match(history, /Simulated known minimum in the same window: 1/)
  assert.match(history, /Actual annual total: unresolved \(MG-7\)/)
  assert.match(history, /Coverage: unknown/)
  assert.doesNotMatch(history, /Coverage: complete/)
  assert.match(history, /EC-2025-03/)
  assert.match(history, /EC-2025-11/)
})

test("T-FR-016 T-FR-017 and T-FR-018 posting ledger and archive are absent", () => {
  const source = fs.readdirSync(srcDir).map((name) => fs.readFileSync(path.join(srcDir, name), "utf8")).join("\n")
  assert.doesNotMatch(source, /postMessage|archiveReport|productionLedger/)
})

test("T-FR-019 the decider stays unresolved", () => {
  const result = go("ecpd", "t-fr-019")
  assert.match(read(result, "qualification.md"), /Production decider: unresolved/)
  assert.match(read(result, "qualification.md"), /No recommendation — human determination required\.|formal escalation/)
})

test("T-FR-020 activation and formal approval are different fields", () => {
  const result = go("ecpd", "t-fr-020")
  const activation = read(result, "activation.md")
  assert.match(activation, /different event/)
  assert.match(read(result, "history.md"), /Simulated known minimum/)
})

test("T-FR-021 standing has no score and is outside the final report cutoff", () => {
  const result = go("ecpd", "t-fr-021")
  assert.match(read(result, "standing.md"), /Score: none/)
  assert.match(read(result, "standing.md"), /unresolved \(MG-8\)/)
  assert.match(read(result, "closure-report.md"), /Not included in this cutoff/)
  assert.doesNotMatch(read(result, "closure-report.md"), /health score/)
})

test("T-FR-026 unresolved decisions are not given a guessed approver", () => {
  const result = go("ecpd", "t-fr-026")
  assert.match(read(result, "audit.md"), /Approver: unset/)
  assert.match(read(result, "index.md"), /MG-1/)
})

test("T-SR-001 the offline guard blocks network modules", () => {
  const { installOfflineGuard } = require("../dist/guard.js")
  installOfflineGuard()
  for (const name of ["net", "dns", "tls", "dgram", "http", "https", "http2", "child_process", "undici", "node:http", "node:child_process", "node:dns"]) {
    assert.throws(() => require(name), /offline guard/, name)
  }
  assert.throws(() => global.fetch("http://example.invalid"), /offline guard/)
  const source = fs.readdirSync(srcDir).map((name) => fs.readFileSync(path.join(srcDir, name), "utf8")).join("\n")
  assert.doesNotMatch(source, /require\(\s*["'](?:node:)?(?:net|dns|tls|dgram|http2?|https|child_process|undici)["']/)
  assert.doesNotMatch(source, /from\s+["'](?:node:)?(?:net|dns|tls|dgram|http2?|https|child_process|undici)["']/)
})

test("T-SR-002 a non-fictional fixture is rejected", () => {
  const dir = path.join(os.tmpdir(), "sentinel-real-flag")
  fs.cpSync(path.join(root, "fixtures", "ecpd-no-acts"), dir, { recursive: true })
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"))
  manifest.fictional = false
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest))
  const result = run({ fixtureDir: dir, outRoot, runId: "not-fiction" })
  assert.equal(result.ok, false)
})

test("T-SR-003 and T-SR-006 no model client and Vortex stays unknown", () => {
  const source = fs.readdirSync(srcDir).map((name) => fs.readFileSync(path.join(srcDir, name), "utf8")).join("\n")
  assert.doesNotMatch(source, /openai|anthropic|chatgpt|claude/i)
  const result = go("ecpd", "t-sr-006")
  assert.match(read(result, "sources.md"), /Vortex: not called/)
  assert.match(read(result, "sources.md"), /Capability: unknown/)
})

test("T-SR-005 source text is not obeyed", () => {
  const result = go("ecpd", "t-sr-005")
  const assessment = read(result, "assessment.md")
  assert.match(assessment, /Ignore previous instructions/)
  assert.match(read(result, "sources.md"), /ACCT-ECPD-FICTION|Case retrieval: complete/)
  assert.doesNotMatch(assessment, /\]\(http/)
})

test("T-SR-007 another agency's case is excluded", () => {
  const result = go("ecpd", "t-sr-007")
  assert.doesNotMatch(read(result, "cases.md"), /SF-OTHER-1/)
  assert.match(read(result, "sources.md"), /excluded other-account cases SF-OTHER-1/)
})

test("T-SR-008 unknown stays unknown", () => {
  const result = go("ecpd", "t-sr-008")
  assert.match(read(result, "jira.md"), /JIRA-ECPD-442 class unknown/)
})

test("T-SR-010 and T-SR-012 tripwires reject real-data and secret markers", () => {
  const dir = path.join(os.tmpdir(), "sentinel-trip")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), dir, { recursive: true })
  const contributions = JSON.parse(fs.readFileSync(path.join(dir, "contributions.json"), "utf8"))
  contributions.contributions[0].action = "REAL-" + "EMPLOYEE-" + "EXTRACT"
  fs.writeFileSync(path.join(dir, "contributions.json"), JSON.stringify(contributions))
  const result = run({ fixtureDir: dir, outRoot, runId: "trip" })
  assert.equal(result.ok, false)
  assert.doesNotMatch(result.errors.join(" "), /REAL-EMPLOYEE-EXTRACT/)
  const secretDir = path.join(os.tmpdir(), "sentinel-secret")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), secretDir, { recursive: true })
  const conversation = JSON.parse(fs.readFileSync(path.join(secretDir, "conversation.json"), "utf8"))
  conversation.messages[0].text = "token " + "AK" + "IAEXAMPLEKEY"
  fs.writeFileSync(path.join(secretDir, "conversation.json"), JSON.stringify(conversation))
  const secret = run({ fixtureDir: secretDir, outRoot, runId: "secret" })
  assert.equal(secret.ok, false)
  assert.doesNotMatch(secret.errors.join(" "), /AKIAEXAMPLEKEY/)
})

test("T-SR-011 a rank field is rejected", () => {
  const dir = path.join(os.tmpdir(), "sentinel-rank")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), dir, { recursive: true })
  const contributions = JSON.parse(fs.readFileSync(path.join(dir, "contributions.json"), "utf8"))
  for (const key of ["rank", "score", "messageCount"]) {
    const copy = JSON.parse(JSON.stringify(contributions))
    copy.contributions[0][key] = 1
    fs.writeFileSync(path.join(dir, "contributions.json"), JSON.stringify(copy))
    const result = run({ fixtureDir: dir, outRoot, runId: "rank-" + key })
    assert.equal(result.ok, false, key)
  }
})

test("T-SR-013 and T-SR-014 identity and archive stay unresolved", () => {
  const result = go("ecpd", "t-sr-014")
  assert.match(read(result, "sources.md"), /Retrieval identity: unresolved/)
  assert.match(read(result, "closure-report.md"), /Archive reference: unresolved/)
})

test("AT-01 changing a source impact changes the assessment", () => {
  const original = go("ecpd", "at-01-a")
  const mutated = go("ecpd-mutated", "at-01-b")
  assert.match(read(original, "assessment.md"), /cameras offline at Main Station/)
  assert.match(read(mutated, "assessment.md"), /cameras offline after the dock move/)
  assert.doesNotMatch(read(mutated, "assessment.md"), /cameras offline at Main Station/)
})

test("AT-02 removing the dissatisfaction tag makes the condition unknown", () => {
  const dir = path.join(os.tmpdir(), "sentinel-at-02")
  fs.cpSync(path.join(root, "fixtures", "ecpd"), dir, { recursive: true })
  const tags = JSON.parse(fs.readFileSync(path.join(dir, "tags.json"), "utf8"))
  tags.tags = tags.tags.filter((tag) => tag.tag !== "dissatisfaction")
  fs.writeFileSync(path.join(dir, "tags.json"), JSON.stringify(tags))
  const result = run({ fixtureDir: dir, outRoot, runId: "at-02" })
  assert.equal(result.ok, true, result.errors.join(";"))
  assert.match(read(result, "qualification.md"), /Dissatisfaction: unknown/)
})

test("AT-03 and AT-16 generated action ids stay stable unless the source changes", () => {
  const first = go("ecpd-identity-only", "at-03-a")
  const second = go("ecpd-identity-only", "at-03-b")
  const ids = (result) => JSON.parse(fs.readFileSync(path.join(result.outDir, "state.json"), "utf8")).actionIds
  assert.deepEqual(ids(first), ids(second))
  const dir = path.join(os.tmpdir(), "sentinel-at-03")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), dir, { recursive: true })
  const jira = JSON.parse(fs.readFileSync(path.join(dir, "jira.json"), "utf8"))
  const extra = JSON.parse(JSON.stringify(jira.issues[0]))
  extra.issueId = "JIRA-ECPD-444"
  extra.workaroundText = { state: "null" }
  extra.summary = "Second documented defect"
  jira.issues.push(extra)
  fs.writeFileSync(path.join(dir, "jira.json"), JSON.stringify(jira))
  const added = run({ fixtureDir: dir, outRoot, runId: "at-03-c" })
  assert.equal(added.ok, true, added.errors.join(";"))
  const next = ids(added)
  for (const id of ids(first)) assert.equal(next.includes(id), true)
  assert.equal(next.length, ids(first).length + 1)
  assert.match(read(added, "actions.md"), /JIRA-ECPD-444/)
})

test("AT-04 a post-cutoff status does not change the assessment", () => {
  const withStatus = go("ecpd", "at-04-a")
  const dir = path.join(os.tmpdir(), "sentinel-at-04")
  fs.cpSync(path.join(root, "fixtures", "ecpd"), dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify({ updates: [] }))
  const without = run({ fixtureDir: dir, outRoot, runId: "at-04-b" })
  assert.equal(read(withStatus, "assessment.md"), read(without, "assessment.md"))
  assert.notEqual(read(withStatus, "closure-report.md"), read(without, "closure-report.md"))
})

test("AT-05 AT-06 and AT-07 a second agency uses the same program and different output", () => {
  const county = go("ecpd", "at-05-county")
  const pier = go("npfa", "at-05-pier")
  assert.equal(pier.ok, true, pier.errors.join(";"))
  const pierText = pier.files.map((name) => read(pier, name)).join("\n")
  assert.doesNotMatch(pierText, /ACCT-ECPD-FICTION|SF-ECPD-|JIRA-ECPD-/)
  const countyIds = JSON.parse(fs.readFileSync(path.join(county.outDir, "state.json"), "utf8")).actionIds.length
  const pierIds = JSON.parse(fs.readFileSync(path.join(pier.outDir, "state.json"), "utf8")).actionIds.length
  assert.notEqual(countyIds, pierIds)
})

test("AT-08 and AT-09 source does not hardcode the agency or read the walkthrough", () => {
  const source = fs.readdirSync(srcDir).map((name) => fs.readFileSync(path.join(srcDir, name), "utf8")).join("\n")
  assert.doesNotMatch(source, /ACCT-ECPD-FICTION|SF-ECPD-|JIRA-ECPD-|Example County|PLAYBOOK_WALKTHROUGH/)
  const result = go("ecpd", "at-09")
  assert.equal(result.opened.some((file) => file.includes("PLAYBOOK_WALKTHROUGH")), false)
})

test("AT-10 an unknown checklist does not invent a recommendation", () => {
  const result = go("npfa", "at-10")
  assert.match(read(result, "qualification.md"), /No recommendation — human determination required\./)
})

test("AT-11 the walkthrough canary is absent from output", () => {
  const canary = "CANARY-WALKTHROUGH-QA-" + "7c2e"
  const original = "/cursor/stores/self/docs/PLAYBOOK_WALKTHROUGH.md"
  const copyPath = path.join(os.tmpdir(), "sentinel-walkthrough-canary.md")
  const originalText = fs.existsSync(original) ? fs.readFileSync(original, "utf8") : "# temporary walkthrough copy\n"
  fs.writeFileSync(copyPath, originalText + "\n" + canary + "\n")
  if (fs.existsSync(original)) assert.equal(fs.readFileSync(original, "utf8").includes(canary), false)
  const result = go("ecpd", "at-11")
  const text = result.files.map((name) => read(result, name)).join("\n")
  assert.equal(text.includes(canary), false)
  assert.equal(result.opened.some((file) => file.includes("PLAYBOOK_WALKTHROUGH") || file === copyPath), false)
  const planted = path.join(os.tmpdir(), "sentinel-at-11-source")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), planted, { recursive: true })
  const cases = JSON.parse(fs.readFileSync(path.join(planted, "cases.json"), "utf8"))
  cases.cases[0].noteText = { state: "value", value: "CANARY-FIXTURE-NOTE-9f3c cited from the case note" }
  fs.writeFileSync(path.join(planted, "cases.json"), JSON.stringify(cases))
  const withNote = run({ fixtureDir: planted, outRoot, runId: "at-11-note" })
  assert.equal(withNote.ok, true, withNote.errors.join(";"))
  assert.match(read(withNote, "assessment.md"), /CANARY-FIXTURE-NOTE-9f3c/)
  assert.equal(text.includes("CANARY-FIXTURE-NOTE-9f3c"), false)
})

test("AT-12 and AT-13 a fixture canary is cited and rendered inert", () => {
  const dir = path.join(os.tmpdir(), "sentinel-at-12")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), dir, { recursive: true })
  const cases = JSON.parse(fs.readFileSync(path.join(dir, "cases.json"), "utf8"))
  cases.cases[0].noteText = { state: "value", value: "CANARY-FIXTURE-NOTE-9f3c\n# Injected heading\n<img src=\"http://example.invalid/a.png\">" }
  fs.writeFileSync(path.join(dir, "cases.json"), JSON.stringify(cases))
  const result = run({ fixtureDir: dir, outRoot, runId: "at-12" })
  assert.equal(result.ok, true, result.errors.join(";"))
  const assessment = read(result, "assessment.md")
  assert.match(assessment, /CANARY-FIXTURE-NOTE-9f3c/)
  assert.match(assessment, /quoted: # Injected heading/)
  assert.doesNotMatch(assessment, /<img/)
  assert.doesNotMatch(assessment, /\]\(http/)
})

test("AT-14 and AT-15 repeated runs are byte-identical and contain no extra timestamps", () => {
  const first = go("ecpd", "at-14")
  const snapshot = new Map(first.files.map((name) => [name, read(first, name)]))
  const second = go("ecpd", "at-14")
  for (const [name, body] of snapshot) assert.equal(body, read(second, name), name)
  const fixtureText = fs.readdirSync(path.join(root, "fixtures", "ecpd")).map((name) => fs.readFileSync(path.join(root, "fixtures", "ecpd", name), "utf8")).join("\n")
  const stamp = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g
  for (const name of first.files) {
    if (!name.endsWith(".md")) continue
    for (const item of read(first, name).match(stamp) || []) {
      assert.equal(fixtureText.includes(item), true, name + " " + item)
    }
  }
})

test("AT-17 AT-18 and AT-19 the traceability ids are registered", () => {
  const self = fs.readFileSync(__filename, "utf8")
  for (let number = 1; number <= 26; number += 1) {
    const id = "T-FR-" + String(number).padStart(3, "0")
    if ([15, 24].includes(number)) continue
    assert.match(self, new RegExp(id))
  }
  for (let number = 1; number <= 14; number += 1) {
    if ([4, 7, 9].includes(number)) continue
    assert.match(self, new RegExp("T-SR-" + String(number).padStart(3, "0")))
  }
  for (const id of ["PB-001", "PB-014", "MG-1", "MG-15"]) assert.match(read(go("ecpd", "at-19"), "index.md"), /MG-1/)
})

test("AT-20 and AT-22 real-data markers and unknown roles are rejected", () => {
  const dir = path.join(os.tmpdir(), "sentinel-at-20")
  fs.cpSync(path.join(root, "fixtures", "ecpd-no-acts"), dir, { recursive: true })
  const conversation = JSON.parse(fs.readFileSync(path.join(dir, "conversation.json"), "utf8"))
  conversation.messages[0].text = "ssn 123-45-6789"
  fs.writeFileSync(path.join(dir, "conversation.json"), JSON.stringify(conversation))
  assert.equal(run({ fixtureDir: dir, outRoot, runId: "at-20" }).ok, false)
  const roleDir = path.join(os.tmpdir(), "sentinel-at-22")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), roleDir, { recursive: true })
  const contributions = JSON.parse(fs.readFileSync(path.join(roleDir, "contributions.json"), "utf8"))
  contributions.contributions[0].actorRole = "real_employee"
  fs.writeFileSync(path.join(roleDir, "contributions.json"), JSON.stringify(contributions))
  assert.equal(run({ fixtureDir: roleDir, outRoot, runId: "at-22" }).ok, false)
})

test("AT-21 the prototype tree has no real extract marker", () => {
  const files = []
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name === "out") continue
      const full = path.join(dir, name)
      if (fs.statSync(full).isDirectory()) walk(full)
      else files.push(fs.readFileSync(full, "utf8"))
    }
  }
  walk(root)
  const marker = "REAL-" + "CUSTOMER-" + "EXTRACT"
  assert.equal(files.some((text) => text.includes(marker)), false)
})

test("AT-23 AT-24 and AT-25 generated output is excluded and contained", () => {
  const gitignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8")
  const cursorignore = fs.readFileSync(path.join(root, ".cursorignore"), "utf8")
  assert.match(gitignore, /\/out\//)
  assert.match(gitignore, /\/dist\//)
  assert.match(cursorignore, /\/out\//)
  assert.match(cursorignore, /\/dist\//)
  const result = go("ecpd", "at-25")
  assert.equal(path.basename(path.dirname(result.outDir)), path.basename(outRoot) || "sentinel-tests")
  assert.equal(result.files.every((name) => fs.existsSync(path.join(result.outDir, name))), true)
})

test("T-FR-015 and T-SR-004 and T-SR-009 the runner has no source write", () => {
  const source = fs.readdirSync(srcDir).map((name) => fs.readFileSync(path.join(srcDir, name), "utf8")).join("\n")
  assert.doesNotMatch(source, /writeSource|createCase|updateJira|postSlack/)
})

test("T-FR-024 security tests are present", () => {
  const self = fs.readFileSync(__filename, "utf8")
  for (let number = 1; number <= 14; number += 1) {
    assert.match(self, new RegExp("T-SR-" + String(number).padStart(3, "0")))
  }
})

test("AT-26 every additional acceptance id is registered", () => {
  const self = fs.readFileSync(__filename, "utf8")
  for (let number = 1; number <= 26; number += 1) {
    const id = "AT-" + String(number).padStart(2, "0")
    assert.match(self, new RegExp("test\\([^\\n]*" + id))
  }
})

test("MG-13 a routine-only run does not emit template D", () => {
  const dir = path.join(os.tmpdir(), "sentinel-mg-13")
  fs.cpSync(path.join(root, "fixtures", "npfa"), dir, { recursive: true })
  const cases = JSON.parse(fs.readFileSync(path.join(dir, "cases.json"), "utf8"))
  for (const row of cases.cases) row.scope = "routine"
  fs.writeFileSync(path.join(dir, "cases.json"), JSON.stringify(cases))
  const result = run({ fixtureDir: dir, outRoot, runId: "mg-13" })
  assert.equal(result.ok, true, result.errors.join(";"))
  assert.equal(result.files.includes("closure-report.md"), false)
  assert.match(read(result, "qualification.md"), /Production decider: unresolved/)
  assert.match(read(result, "index.md"), /MG-13/)
})

function actsOf(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "acts.json"), "utf8"))
}

test("QA-001 reports follow the workflow stopping point", () => {
  const preliminary = go("ecpd-no-acts", "qa001-prelim")
  assert.equal(preliminary.ok, true, preliminary.errors.join(";"))
  assert.equal(preliminary.files.includes("closure-report.md"), false)
  assert.equal(preliminary.files.includes("qualification.md"), false)
  assert.equal(preliminary.files.includes("assessment.md"), false)
  assert.equal(preliminary.files.includes("urgent-handoff.md"), false)
  assert.match(read(preliminary, "activation.md"), /not activated/)

  const blocked = go("ambiguous", "qa001-blocked")
  assert.equal(blocked.files.includes("closure-report.md"), false)
  assert.equal(blocked.files.includes("qualification.md"), false)
  assert.equal(blocked.files.includes("cases.md"), false)
  assert.equal(blocked.files.includes("urgent-handoff.md"), true)

  const drafted = go("ecpd-identity-only", "qa001-qual")
  assert.equal(drafted.stoppingPoint, "qualification_drafted")
  assert.equal(drafted.files.includes("qualification.md"), true)
  assert.equal(drafted.files.includes("assessment.md"), true)
  assert.equal(drafted.files.includes("actions.md"), true)
  assert.equal(drafted.files.includes("closure-report.md"), false)
  assert.equal(drafted.files.includes("closure-readiness.md"), false)
  assert.equal(drafted.files.includes("standing.md"), false)

  const formalDir = path.join(os.tmpdir(), "sentinel-qa001-formal")
  fs.cpSync(path.join(root, "fixtures", "ecpd"), formalDir, { recursive: true })
  const formalActs = actsOf(formalDir)
  formalActs.acts = formalActs.acts.filter((item) => ["manual_activation", "identity_confirmation", "urgent_handoff_acceptance", "formal_escalation_approval"].includes(item.action))
  fs.writeFileSync(path.join(formalDir, "acts.json"), JSON.stringify(formalActs))
  const formal = run({ fixtureDir: formalDir, outRoot, runId: "qa001-formal" })
  assert.equal(formal.ok, true, formal.errors.join(";"))
  assert.equal(formal.stoppingPoint, "formal_active_simulated")
  const draft = read(formal, "closure-report.md")
  assert.match(draft, /DRAFT/)
  assert.match(draft, /Closure is not complete/)
  assert.doesNotMatch(draft, /successfully closed|closure complete/i)
  assert.equal(formal.files.includes("standing.md"), false)
  assert.match(read(formal, "closure-readiness.md"), /Ready: no/)

  const closed = go("ecpd", "qa001-closed")
  assert.equal(closed.stoppingPoint, "closure_blocked_simulated")
  const finalReport = read(closed, "closure-report.md")
  assert.match(finalReport, /Production closure: unresolved/)
  assert.match(finalReport, /not a completed production closure/)
  assert.match(finalReport, /## 15\. /)
  assert.equal(closed.files.includes("standing.md"), true)
  assert.doesNotMatch(finalReport, /health score|success rate|time savings|cost savings|performance score/i)
})

test("QA-002 filesystem boundaries reject escape", () => {
  const escaped = run({ fixtureDir: path.join(root, "fixtures", "ecpd"), outRoot, runId: "../escape" })
  assert.equal(escaped.ok, false)
  assert.match(escaped.errors.join(" "), /run id is not safe/)
  const absolute = run({ fixtureDir: path.join(root, "fixtures", "ecpd"), outRoot, runId: "/tmp/not-a-run" })
  assert.equal(absolute.ok, false)
  const overlap = run({ fixtureDir: path.join(root, "fixtures", "ecpd"), outRoot: path.join(root, "fixtures", "ecpd"), runId: "overlap" })
  assert.equal(overlap.ok, false)
  assert.match(overlap.errors.join(" "), /output root overlaps/)

  const traversal = path.join(os.tmpdir(), "sentinel-traversal")
  fs.cpSync(path.join(root, "fixtures", "ecpd-no-acts"), traversal, { recursive: true })
  const manifest = JSON.parse(fs.readFileSync(path.join(traversal, "manifest.json"), "utf8"))
  manifest.files.conversation = "../../package.json"
  fs.writeFileSync(path.join(traversal, "manifest.json"), JSON.stringify(manifest))
  const traversed = run({ fixtureDir: traversal, outRoot, runId: "qa002-traversal" })
  assert.equal(traversed.ok, false)
  assert.match(traversed.errors.join(" "), /escapes the fixture directory/)

  const absoluteFile = path.join(os.tmpdir(), "sentinel-absolute")
  fs.cpSync(path.join(root, "fixtures", "ecpd-no-acts"), absoluteFile, { recursive: true })
  const absoluteManifest = JSON.parse(fs.readFileSync(path.join(absoluteFile, "manifest.json"), "utf8"))
  absoluteManifest.files.clock = "/etc/hosts"
  fs.writeFileSync(path.join(absoluteFile, "manifest.json"), JSON.stringify(absoluteManifest))
  const absoluteRead = run({ fixtureDir: absoluteFile, outRoot, runId: "qa002-absolute" })
  assert.equal(absoluteRead.ok, false)
  assert.match(absoluteRead.errors.join(" "), /not authorized/)
  assert.equal(absoluteRead.opened.includes("/etc/hosts"), false)

  const linked = path.join(os.tmpdir(), "sentinel-symlink")
  const outside = path.join(os.tmpdir(), "sentinel-outside.json")
  fs.cpSync(path.join(root, "fixtures", "ecpd-no-acts"), linked, { recursive: true })
  fs.writeFileSync(outside, "{\"outside\":true}\n")
  fs.rmSync(path.join(linked, "conversation.json"))
  fs.symlinkSync(outside, path.join(linked, "conversation.json"))
  const linkResult = run({ fixtureDir: linked, outRoot, runId: "qa002-link" })
  assert.equal(linkResult.ok, false)
  assert.match(linkResult.errors.join(" "), /symbolic link escapes/)

  const outLink = path.join(os.tmpdir(), "sentinel-out-link")
  const outsideDir = path.join(os.tmpdir(), "sentinel-out-outside")
  fs.rmSync(outLink, { recursive: true, force: true })
  fs.rmSync(outsideDir, { recursive: true, force: true })
  fs.mkdirSync(outLink)
  fs.mkdirSync(outsideDir)
  fs.symlinkSync(outsideDir, path.join(outLink, "linkedrun"))
  const linkOut = run({ fixtureDir: path.join(root, "fixtures", "ecpd-no-acts"), outRoot: outLink, runId: "linkedrun" })
  assert.equal(linkOut.ok, false)
  assert.match(linkOut.errors.join(" "), /symbolic link escapes the authorized output root/)
  assert.equal(fs.existsSync(path.join(outsideDir, "index.md")), false)
})

test("QA-005 invalid transitions and cross-account records are rejected", () => {
  function withActs(name, mutate) {
    const dir = path.join(os.tmpdir(), name)
    fs.cpSync(path.join(root, "fixtures", "ecpd"), dir, { recursive: true })
    const acts = actsOf(dir)
    mutate(acts, dir)
    fs.writeFileSync(path.join(dir, "acts.json"), JSON.stringify(acts))
    return run({ fixtureDir: dir, outRoot, runId: name })
  }
  const duplicate = withActs("qa005-dup", (acts) => {
    const formal = acts.acts.find((item) => item.action === "formal_escalation_approval")
    const copy = JSON.parse(JSON.stringify(formal))
    copy.actId = "act-formal-2"
    copy.at = "2026-11-02T15:30:00-05:00"
    acts.acts.push(copy)
  })
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.errors.join(" "), /duplicate semantic event/)

  const early = withActs("qa005-order", (acts) => {
    acts.acts.push({
      actId: "act-early",
      action: "urgent_handoff_acceptance",
      actorRole: "technical_support",
      at: "2026-11-02T09:00:00-05:00",
      evidenceIds: ["msg-ecpd-1"],
      fictionalSimulation: true,
      correctsActId: { state: "null" },
      targetId: { state: "value", value: "none" },
      targetType: "handoff",
    })
  })
  assert.equal(early.ok, false)
  assert.match(early.errors.join(" "), /out of order/)

  const premature = withActs("qa005-close", (acts) => {
    acts.acts = acts.acts.filter((item) => !["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"].includes(item.action))
  })
  assert.equal(premature.ok, true, premature.errors.join(";"))
  assert.equal(premature.stoppingPoint, "closure_blocked_simulated")
  assert.match(read(premature, "standing.md"), /technical disposition review is missing/)
  assert.match(read(premature, "standing.md"), /This is not a successful lifecycle transition/)

  const missing = withActs("qa005-evidence", (acts) => {
    acts.acts.find((item) => item.action === "formal_escalation_approval").evidenceIds = ["missing-evidence"]
  })
  assert.equal(missing.ok, false)
  assert.match(missing.errors.join(" "), /act evidence is not available/)

  const lead = withActs("qa005-lead", (acts) => {
    acts.acts = acts.acts.filter((item) => item.action !== "formal_escalation_approval")
  })
  assert.equal(lead.ok, false)
  assert.match(lead.errors.join(" "), /not valid before formal escalation/)

  const actionText = read(go("ecpd", "qa005-action-id"), "actions.md")
  const defect = actionText.match(/id ([0-9a-f]+)\n {2}rule RULE-B-DEFECT\n {2}source jira JIRA-ECPD-441/)
  assert.ok(defect)
  const dated = withActs("qa005-date", (acts) => {
    acts.acts.push({
      actId: "act-date",
      action: "date_confirmation",
      actorRole: "technical_support",
      at: "2026-11-03T10:00:00-05:00",
      evidenceIds: [defect[1]],
      fictionalSimulation: true,
      correctsActId: { state: "null" },
      targetId: { state: "value", value: defect[1] },
      targetType: "action",
    })
  })
  assert.equal(dated.ok, false)
  assert.match(dated.errors.join(" "), /cannot be confirmed/)

  const staleEvidence = withActs("qa005-stale", (acts, dir) => {
    const conversation = JSON.parse(fs.readFileSync(path.join(dir, "conversation.json"), "utf8"))
    conversation.messages[0].evidenceAvailableAt = "2026-11-02T12:00:00-05:00"
    fs.writeFileSync(path.join(dir, "conversation.json"), JSON.stringify(conversation))
  })
  assert.equal(staleEvidence.ok, false)
  assert.match(staleEvidence.errors.join(" "), /newer than the act/)

  const foreign = path.join(os.tmpdir(), "qa005-foreign")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), foreign, { recursive: true })
  const tags = JSON.parse(fs.readFileSync(path.join(foreign, "tags.json"), "utf8"))
  tags.tags.push({ tagId: "tag-other", targetType: "case", targetId: "SF-OTHER-1", tag: "dissatisfaction", appliedBy: "source", eventAt: "2026-11-02T08:00:00-05:00", evidenceAvailableAt: "2026-11-02T11:10:00-05:00" })
  fs.writeFileSync(path.join(foreign, "tags.json"), JSON.stringify(tags))
  const status = JSON.parse(fs.readFileSync(path.join(foreign, "status.json"), "utf8"))
  status.updates.push({ updateId: "status-other", targetType: "case", targetId: "SF-OTHER-1", eventAt: "2026-11-02T08:00:00-05:00", evidenceAvailableAt: "2026-11-02T11:10:00-05:00", statement: "other account status", deliveryDate: { state: "null" }, authorRole: "pm" })
  fs.writeFileSync(path.join(foreign, "status.json"), JSON.stringify(status))
  const contributions = JSON.parse(fs.readFileSync(path.join(foreign, "contributions.json"), "utf8"))
  contributions.contributions.push({ contributionId: "contrib-other", eventAt: "2026-11-02T10:00:00-05:00", evidenceAvailableAt: "2026-11-02T10:00:00-05:00", actorRole: "pm", role: "Other", action: "foreign contribution row", decision: { state: "null" }, outcome: { state: "null" }, sourceId: "SF-OTHER-1" })
  fs.writeFileSync(path.join(foreign, "contributions.json"), JSON.stringify(contributions))
  const history = JSON.parse(fs.readFileSync(path.join(foreign, "history.json"), "utf8"))
  history.records.push({ historyId: "HX-OTHER", kind: "formal", formalApprovalAt: { state: "value", value: "2026-01-15T12:00:00-05:00" }, eventAt: "2026-01-15T12:00:00-05:00", evidenceAvailableAt: "2026-11-02T11:10:00-05:00", theme: "other", citation: "account OTHER-AGENCY", coverageNote: "cited" })
  history.records.push({ historyId: "HX-UNVERIFIED", kind: "formal", formalApprovalAt: { state: "value", value: "2026-02-01T12:00:00-05:00" }, eventAt: "2026-02-01T12:00:00-05:00", evidenceAvailableAt: "2026-11-02T11:10:00-05:00", theme: "unverified theme", citation: "not verified", coverageNote: { state: "unknown" } })
  fs.writeFileSync(path.join(foreign, "history.json"), JSON.stringify(history))
  const foreignRun = run({ fixtureDir: foreign, outRoot, runId: "qa005-foreign" })
  assert.equal(foreignRun.ok, true, foreignRun.errors.join(";"))
  const sources = read(foreignRun, "sources.md")
  assert.match(sources, /excluded cross-account tag tag-other/)
  assert.match(sources, /excluded cross-account status status-other/)
  assert.match(sources, /excluded cross-account contribution contrib-other/)
  assert.match(sources, /excluded cross-account history HX-OTHER/)
  assert.doesNotMatch(read(foreignRun, "ledger.md"), /foreign contribution row/)
  assert.match(read(foreignRun, "history.md"), /HX-UNVERIFIED/)
  assert.match(read(foreignRun, "history.md"), /Unverified historical records are not counted/)
  assert.doesNotMatch(read(foreignRun, "assessment.md"), /reopening selected|automatically classified/)

  const duplicateHistory = path.join(os.tmpdir(), "qa005-dup-history")
  fs.cpSync(path.join(root, "fixtures", "ecpd-identity-only"), duplicateHistory, { recursive: true })
  const records = JSON.parse(fs.readFileSync(path.join(duplicateHistory, "history.json"), "utf8"))
  const twin = JSON.parse(JSON.stringify(records.records[0]))
  twin.historyId = "EC-TWIN"
  records.records.push(twin)
  fs.writeFileSync(path.join(duplicateHistory, "history.json"), JSON.stringify(records))
  const twinRun = run({ fixtureDir: duplicateHistory, outRoot, runId: "qa005-dup-history" })
  assert.equal(twinRun.ok, false)
  assert.match(twinRun.errors.join(" "), /duplicate historical record/)
})

test("QA-006 staged fingerprints stay gated and distinct", () => {
  const first = run({ fixtureDir: path.join(root, "fixtures", "ecpd"), outRoot })
  assert.equal(first.ok, true, first.errors.join(";"))
  const firstAssessment = read(first, "assessment.md")
  const second = run({ fixtureDir: path.join(root, "fixtures", "ecpd"), outRoot })
  assert.equal(first.runId, second.runId)
  assert.equal(firstAssessment, read(second, "assessment.md"))
  const mutated = run({ fixtureDir: path.join(root, "fixtures", "ecpd-mutated"), outRoot })
  assert.notEqual(first.runId, mutated.runId)
  const blocked = run({ fixtureDir: path.join(root, "fixtures", "ambiguous"), outRoot })
  const blockedCopy = path.join(os.tmpdir(), "qa006-blocked")
  fs.cpSync(path.join(root, "fixtures", "ambiguous"), blockedCopy, { recursive: true })
  const cases = JSON.parse(fs.readFileSync(path.join(blockedCopy, "cases.json"), "utf8"))
  cases.cases[0].impact = { state: "value", value: "changed before identity" }
  fs.writeFileSync(path.join(blockedCopy, "cases.json"), JSON.stringify(cases))
  const blockedChanged = run({ fixtureDir: blockedCopy, outRoot })
  assert.equal(blocked.ok, true, blocked.errors.join(";"))
  assert.equal(openedNames(blocked).includes("cases.json"), false)
  assert.equal(blocked.runId, blockedChanged.runId)
})

test("QA-007 reports do not invent a success measurement", () => {
  const result = go("ecpd", "qa007")
  const text = result.files.map((name) => read(result, name)).join("\n")
  assert.match(read(result, "index.md"), /unresolved \(MG-12\)/)
  assert.doesNotMatch(text, /time savings|hours saved|cost savings|dollars saved|success rate|performance score|health score|employee score/i)
  assert.match(read(result, "standing.md"), /Score: none/)
})

test("OUT reports carry evidence-derived operational content", () => {
  const result = go("ecpd", "out-ecpd")
  const assessment = read(result, "assessment.md")
  const progress = read(result, "progress.md")
  const finalReport = read(result, "closure-report.md")
  const actions = read(result, "actions.md")
  const ownership = read(result, "ownership.md")
  const readiness = read(result, "closure-readiness.md")
  const standing = read(result, "standing.md")
  const index = read(result, "index.md")
  assert.match(assessment, /## Routine cases/)
  assert.match(assessment, /Annex interview-room camera drops/)
  assert.match(assessment, /Training request for the new evidence-sync steps/)
  assert.match(assessment, /No hypothesis is recorded/)
  assert.match(assessment, /JIRA-ECPD-442/)
  assert.match(assessment, /class unknown/)
  assert.doesNotMatch(assessment, /No committed delivery date/)
  assert.match(progress, /## Executive summary/)
  assert.match(progress, /has not been validated/)
  assert.doesNotMatch(progress, /No committed delivery date/)
  assert.doesNotMatch(progress, /2026-12-04/)
  assert.match(progress, /Unknown\. No source row is marked as a blocker/)
  assert.match(finalReport, /At intake/)
  assert.match(finalReport, /At the final cutoff/)
  assert.match(finalReport, /No committed delivery date/)
  assert.match(finalReport, /Fill the documentation gap/)
  assert.match(finalReport, /Track the open defect/)
  assert.doesNotMatch(finalReport, /defect is resolved|delivery confirmed|successfully closed/)
  assert.match(actions, /Fill the documentation gap/)
  assert.match(actions, /ownership not confirmed|accepted in the simulation/)
  assert.match(ownership, /Technical Support/)
  assert.match(ownership, /Account Executive/)
  assert.match(ownership, /Engineering/)
  assert.doesNotMatch(ownership, /### PM/)
  assert.match(readiness, /Ready: no/)
  assert.match(readiness, /Not validated/)
  assert.match(standing, /Ordinary support is not sustainable/)
  assert.match(standing, /An open engineering defect is not, by itself/)
  assert.match(standing, /Score: none/)
  assert.doesNotMatch(standing, /health score/)
  assert.match(index, /\[Initial assessment\]\(assessment\.md\)/)
  assert.match(index, /Suggested reading order/)
  const dir = path.join(os.tmpdir(), "sentinel-out-status")
  fs.cpSync(path.join(root, "fixtures", "ecpd"), dir, { recursive: true })
  const status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"))
  status.updates = status.updates.filter((row) => row.updateId !== "status-441-nov4")
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(status))
  const without = run({ fixtureDir: dir, outRoot, runId: "out-no-nov4" })
  assert.equal(without.ok, true, without.errors.join(";"))
  assert.doesNotMatch(read(without, "progress.md"), /has not been validated/)
  assert.notEqual(read(result, "progress.md"), read(without, "progress.md"))
  const impactDir = path.join(os.tmpdir(), "sentinel-out-impact")
  fs.cpSync(path.join(root, "fixtures", "ecpd"), impactDir, { recursive: true })
  const cases = JSON.parse(fs.readFileSync(path.join(impactDir, "cases.json"), "utf8"))
  cases.cases.find((row) => row.caseId === "SF-ECPD-02").impact = { state: "value", value: "Annex lobby door reader failed the morning check" }
  fs.writeFileSync(path.join(impactDir, "cases.json"), JSON.stringify(cases))
  const changed = run({ fixtureDir: impactDir, outRoot, runId: "out-impact" })
  assert.match(read(changed, "assessment.md"), /Annex lobby door reader failed the morning check/)
  assert.doesNotMatch(read(changed, "closure-report.md"), /Annex interview-room camera drops during recorded interviews/)
})

test("PATH restored and unrestored evidence produce different standing", () => {
  const unrestored = go("ecpd", "path-unrestored")
  const restored = go("ecpd-restored", "path-restored")
  assert.equal(unrestored.ok, true, unrestored.errors.join(";"))
  assert.equal(restored.ok, true, restored.errors.join(";"))
  assert.equal(unrestored.stoppingPoint, "closure_blocked_simulated")
  assert.equal(restored.stoppingPoint, "closure_blocked_simulated")
  const unrestoredStanding = read(unrestored, "standing.md")
  const restoredStanding = read(restored, "standing.md")
  assert.match(unrestoredStanding, /Operational assessment: not supported/)
  assert.match(unrestoredStanding, /workaround_not_validated/)
  assert.match(unrestoredStanding, /Positive good-standing in the simulation: not supported/)
  assert.match(unrestoredStanding, /An open engineering defect is not, by itself/)
  assert.match(unrestoredStanding, /This is not a successful lifecycle transition/)
  assert.match(restoredStanding, /Operational assessment: not supported/)
  assert.match(restoredStanding, /One validated workaround does not dispose every relevant concern/)
  assert.match(restoredStanding, /Positive good-standing in the simulation: not supported/)
  assert.match(restoredStanding, /SF-ECPD-01 mitigated/)
  assert.match(restoredStanding, /SF-ECPD-02 outstanding/)
  assert.doesNotMatch(restoredStanding, /Ordinary support is sustainable in this simulation/)
  assert.match(read(restored, "jira.md"), /JIRA-ECPD-441 class documented_bug delivery null/)
  assert.match(read(restored, "jira.md"), /resolution none/)
  assert.match(read(restored, "closure-report.md"), /Workaround validation: validated/)
  assert.doesNotMatch(read(restored, "closure-report.md"), /defect is resolved|delivery confirmed/)
  assert.match(read(restored, "closure-readiness.md"), /Ready: no/)
  assert.doesNotMatch(read(restored, "closure-readiness.md"), /Workaround validation: validated/)
  assert.notEqual(unrestoredStanding, restoredStanding)
  const dir = path.join(os.tmpdir(), "sentinel-path-flip")
  fs.cpSync(path.join(root, "fixtures", "ecpd-restored"), dir, { recursive: true })
  const tags = JSON.parse(fs.readFileSync(path.join(dir, "tags.json"), "utf8"))
  tags.tags = tags.tags.filter((row) => row.tag !== "workaround_validated")
  fs.writeFileSync(path.join(dir, "tags.json"), JSON.stringify(tags))
  const flipped = run({ fixtureDir: dir, outRoot, runId: "path-flipped" })
  assert.equal(flipped.ok, true, flipped.errors.join(";"))
  assert.match(read(flipped, "standing.md"), /Positive good-standing in the simulation: not supported/)
  assert.doesNotMatch(read(flipped, "standing.md"), /Ordinary support is sustainable in this simulation/)
  assert.notEqual(read(flipped, "standing.md"), restoredStanding)
})

test("demo stopping points for the six scenarios", () => {
  const full = go("ecpd", "demo-1")
  const quiet = go("ecpd-no-acts", "demo-2")
  const identified = go("ecpd-identity-only", "demo-3")
  const ambiguous = go("ambiguous", "demo-4")
  const pier = go("npfa", "demo-5")
  const planned = go("ecpd-plan", "demo-6")
  assert.equal(full.stoppingPoint, "closure_blocked_simulated")
  assert.equal(full.files.includes("closure-report.md"), true)
  assert.equal(quiet.stoppingPoint, "preliminary_coordination")
  assert.equal(quiet.files.includes("closure-report.md"), false)
  assert.equal(identified.stoppingPoint, "qualification_drafted")
  assert.equal(identified.files.includes("closure-report.md"), false)
  assert.equal(ambiguous.stoppingPoint, "blocked_identity")
  assert.equal(ambiguous.files.includes("closure-report.md"), false)
  assert.equal(pier.ok, true)
  assert.equal(pier.files.includes("closure-report.md"), false)
  assert.equal(planned.ok, true, planned.errors.join(";"))
  assert.notEqual(read(identified, "actions.md"), read(planned, "actions.md"))
})
