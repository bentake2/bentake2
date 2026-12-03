import * as fs from "fs"
import * as path from "path"
import { assertNodeVersion, installOfflineGuard } from "./guard"
import { run } from "./engine"
import { appendLaterEvidence, attachProfile, configureSources, defaultWorkspaceRoot, generateReport, previewActivities, readSavedReport, recoverPreservedP5, recoverPreservedP6, resumeWorkspace, rollbackToP3, rollbackToP5, saveSnapshot, submitAct, submitDesk } from "./workspace"

function arg(name: string): string {
  const index = process.argv.indexOf(name)
  if (index === -1 || !process.argv[index + 1]) {
    throw new Error("missing " + name)
  }
  return process.argv[index + 1]
}

function present(name: string): boolean {
  return process.argv.indexOf(name) !== -1
}

function main(): void {
  assertNodeVersion()
  installOfflineGuard()
  const outRoot = arg("--out")
  const runId = present("--run-id") ? arg("--run-id") : undefined
  const fixture = present("--fixture") ? arg("--fixture") : ""
  const workspace = present("--workspace") ? arg("--workspace") : ""
  const root = present("--workspace-root") ? arg("--workspace-root") : defaultWorkspaceRoot()
  if (!fixture && !workspace) throw new Error("missing --fixture or --workspace")
  if (present("--inspect") && workspace) {
    const preview = previewActivities(root, workspace)
    if (!preview.ok || !preview.state) {
      for (const error of preview.errors) process.stderr.write(error + "\n")
      process.exit(1)
    }
    const state = preview.state
    process.stdout.write(JSON.stringify({
      ok: true,
      revision: preview.revision,
      stoppingPoint: state.stoppingPoint,
      operationalAssessment: state.operationalAssessment,
      closure: state.closure,
      lifecycle: state.lifecycle,
      concerns: state.concerns,
      responsibilities: state.responsibilities,
      intelligence: state.intelligence,
      coverage: preview.sources,
      desk: preview.desk,
      cutoffs: preview.cutoffs,
      savedReports: preview.savedReports,
    }) + "\n")
    return
  }
  if (present("--report-type")) {
    const generated = generateReport(root, workspace, {
      expectedRevision: arg("--report-revision"),
      requestId: arg("--report-request"),
      reportType: arg("--report-type"),
      cutoff: arg("--report-cutoff"),
    })
    if (!generated.ok) {
      for (const error of generated.errors) process.stderr.write(error + "\n")
      process.exit(1)
    }
    const filename = generated.reportId + ".md"
    if (!/^rpt-[0-9]{4}\.md$/.test(filename)) throw new Error("report export name is invalid")
    fs.mkdirSync(outRoot, { recursive: true })
    fs.writeFileSync(path.join(outRoot, filename), generated.content)
    process.stdout.write(JSON.stringify({
      ok: true,
      reportId: generated.reportId,
      reportType: generated.reportType,
      cutoff: generated.cutoff,
      status: generated.status,
      revision: generated.revision,
      idempotent: generated.idempotent,
      content: generated.content,
    }) + "\n")
    return
  }
  if (present("--read-report")) {
    const opened = readSavedReport(root, workspace, arg("--read-report"))
    if (!opened.ok) {
      for (const error of opened.errors) process.stderr.write(error + "\n")
      process.exit(1)
    }
    process.stdout.write(opened.content)
    return
  }
  if (present("--dataset")) {
    const configured = configureSources(root, workspace, arg("--dataset"), arg("--dataset-revision"), arg("--dataset-request"))
    writeResult(configured)
    return
  }
  if (present("--rollback-p3")) {
    writeResult(rollbackToP3(root, workspace))
    return
  }
  if (present("--recover-p5")) {
    writeResult(recoverPreservedP5(root, workspace))
    return
  }
  if (present("--rollback-p5")) {
    writeResult(rollbackToP5(root, workspace))
    return
  }
  if (present("--recover-p6")) {
    writeResult(recoverPreservedP6(root, workspace))
    return
  }
  if (present("--later-evidence")) {
    const appended = appendLaterEvidence(root, workspace, arg("--later-revision"), arg("--later-request"))
    writeResult(appended)
    return
  }
  if (present("--profile")) {
    const attached = attachProfile(root, workspace, arg("--profile"), arg("--profile-revision"), arg("--profile-request"))
    writeResult(attached)
    return
  }
  if (present("--desk-command")) {
    const evidence = present("--desk-evidence") ? arg("--desk-evidence").split(",").filter((item) => item.length > 0) : []
    const recorded = submitDesk(root, workspace, {
      expectedRevision: arg("--desk-revision"),
      requestId: arg("--desk-request"),
      command: arg("--desk-command"),
      actorRole: arg("--desk-role"),
      targetType: arg("--desk-target-type"),
      targetId: arg("--desk-target"),
      text: present("--desk-text") ? arg("--desk-text") : "",
      evidenceIds: evidence,
      status: present("--desk-status") ? arg("--desk-status") : "",
      dueAt: present("--desk-due") ? arg("--desk-due") : null,
    })
    writeResult(recorded)
    return
  }
  if (present("--act-action")) {
    const evidence = arg("--act-evidence").split(",").filter((item) => item.length > 0)
    const target = arg("--act-target")
    const recorded = submitAct(root, workspace, {
      expectedRevision: arg("--act-revision"),
      requestId: arg("--act-request"),
      action: arg("--act-action"),
      actorRole: arg("--act-role"),
      evidenceIds: evidence,
      targetType: arg("--act-target-type"),
      targetId: target === "null" ? null : target,
      satisfactionOutcome: present("--act-satisfaction") ? arg("--act-satisfaction") : undefined,
    })
    writeResult(recorded)
    return
  }
  if (fixture && workspace) {
    const saved = saveSnapshot(root, workspace, fixture)
    if (!saved.ok) {
      for (const error of saved.errors) process.stderr.write(error + "\n")
      process.exit(1)
    }
  }
  const result = fixture
    ? run({ fixtureDir: fixture, outRoot, runId })
    : resumeWorkspace(root, workspace, outRoot, runId)
  if (!result.ok) {
    for (const error of result.errors) process.stderr.write(error + "\n")
    process.exit(1)
  }
  process.stdout.write(result.outDir + "\n")
  process.stdout.write("stopping point: " + result.stoppingPoint + "\n")
  if (!fixture && workspace) process.stdout.write("resumed workspace: " + workspace + "\n")
}

function writeResult(result: { ok: boolean; errors: string[]; stoppingPoint?: string; outDir?: string; revision?: string; actId?: string; outcome?: string; refusalReason?: string; fictionalAt?: string; idempotent?: boolean }): void {
  if (!result.ok && !result.actId) {
    for (const error of result.errors) process.stderr.write(error + "\n")
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({
    ok: result.ok,
    stoppingPoint: result.stoppingPoint,
    revision: result.revision,
    actId: result.actId || "",
    outcome: result.outcome || "",
    refusalReason: result.refusalReason || "",
    fictionalAt: result.fictionalAt || "",
    idempotent: result.idempotent === true,
  }) + "\n")
}

main()
