import { assertNodeVersion, installOfflineGuard } from "./guard"
import { run } from "./engine"

function arg(name: string): string {
  const index = process.argv.indexOf(name)
  if (index === -1 || !process.argv[index + 1]) {
    throw new Error("missing " + name)
  }
  return process.argv[index + 1]
}

function main(): void {
  assertNodeVersion()
  installOfflineGuard()
  const result = run({
    fixtureDir: arg("--fixture"),
    outRoot: arg("--out"),
    runId: process.argv.indexOf("--run-id") === -1 ? undefined : arg("--run-id"),
  })
  if (!result.ok) {
    for (const error of result.errors) process.stderr.write(error + "\n")
    process.exit(1)
  }
  process.stdout.write(result.outDir + "\n")
  process.stdout.write("stopping point: " + result.stoppingPoint + "\n")
}

main()
