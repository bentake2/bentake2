import { assertNodeVersion, installOfflineGuard } from "./guard"
import { run } from "./engine"
import { defaultWorkspaceRoot, resumeWorkspace, saveSnapshot } from "./workspace"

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

main()
