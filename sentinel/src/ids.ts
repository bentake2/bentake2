import { createHash } from "crypto"

export function proposalId(kind: string, code: string, sourceId: string, track: string): string {
  const payload = JSON.stringify({ kind, code, sourceId, track })
  return createHash("sha256").update(payload).digest("hex").slice(0, 16)
}

export function canonicalize(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) out[key] = sortValue(source[key])
    return out
  }
  return value
}
