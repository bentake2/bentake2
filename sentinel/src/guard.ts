const FORBIDDEN = [
  "net",
  "dns",
  "tls",
  "dgram",
  "http",
  "https",
  "http2",
  "child_process",
  "undici",
]

let installed = false

export function installOfflineGuard(): void {
  if (installed) return
  installed = true
  const Module = require("module") as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown
  }
  const original = Module._load
  Module._load = function (request: string, parent: unknown, isMain: boolean): unknown {
    const bare = request.startsWith("node:") ? request.slice(5) : request
    if (FORBIDDEN.indexOf(bare) !== -1 || FORBIDDEN.indexOf(request) !== -1) {
      throw new Error("offline guard blocked a network or process module")
    }
    return original.call(this, request, parent, isMain)
  }
  const g = globalThis as { fetch?: unknown }
  g.fetch = function blockedFetch(): never {
    throw new Error("offline guard blocked fetch")
  }
}

export function assertNodeVersion(): void {
  if (process.version !== "v22.21.0") {
    throw new Error("unsupported Node version " + process.version + "; required v22.21.0")
  }
}
