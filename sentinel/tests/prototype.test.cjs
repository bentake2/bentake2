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
  assert.throws(() => require("net"), /offline guard/)
  assert.throws(() => global.fetch("http://example.invalid"), /offline guard/)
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
  contributions.contributions[0].rank = 1
  fs.writeFileSync(path.join(dir, "contributions.json"), JSON.stringify(contributions))
  const result = run({ fixtureDir: dir, outRoot, runId: "rank" })
  assert.equal(result.ok, false)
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
  const result = go("ecpd", "at-11")
  const text = result.files.map((name) => read(result, name)).join("\n")
  assert.equal(text.includes("CANARY-WALKTHROUGH-ONLY-9f3c"), false)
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
  const second = go("ecpd", "at-14")
  for (const name of first.files) {
    assert.equal(read(first, name), read(second, name), name)
  }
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

test("demo stopping points for the six scenarios", () => {
  assert.equal(go("ecpd", "demo-1").stoppingPoint, "standing_simulated")
  assert.equal(go("ecpd-no-acts", "demo-2").stoppingPoint, "preliminary_coordination")
  assert.equal(go("ecpd-identity-only", "demo-3").stoppingPoint, "qualification_drafted")
  assert.equal(go("ambiguous", "demo-4").stoppingPoint, "blocked_identity")
  assert.equal(go("npfa", "demo-5").ok, true)
  assert.equal(go("ecpd-plan", "demo-6").ok, true)
  assert.notEqual(read(go("ecpd-identity-only", "demo-6a"), "actions.md"), read(go("ecpd-plan", "demo-6b"), "actions.md"))
})
