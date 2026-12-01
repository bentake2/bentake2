import { FixtureError, ROLES, type Envelope } from "./model"

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function assertOnly(obj: Record<string, unknown>, keys: string[], label: string): void {
  for (const key of Object.keys(obj)) {
    if (keys.indexOf(key) === -1) throw new FixtureError(label + " has unknown field")
  }
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) throw new FixtureError(label + " missing required field")
  }
}

export function assertString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new FixtureError(label + " must be a string")
  return value
}

export function assertTimestamp(value: unknown, label: string): string {
  const text = assertString(value, label)
  if (!TS.test(text) || Number.isNaN(Date.parse(text))) throw new FixtureError(label + " has invalid timestamp")
  return text
}

export function time(value: string): number {
  return Date.parse(value)
}

export function envelope(value: unknown, label: string): Envelope {
  if (!isObject(value)) throw new FixtureError(label + " must be an envelope")
  const state = value.state
  if (state === "null" || state === "unknown") {
    assertOnly(value, ["state"], label)
    return { state }
  }
  if (state === "value") {
    assertOnly(value, ["state", "value"], label)
    return { state: "value", value: assertString(value.value, label + " value") }
  }
  if (state === "unresolved") {
    assertOnly(value, ["state", "decisionId"], label)
    return { state: "unresolved", decisionId: assertString(value.decisionId, label + " decision") }
  }
  throw new FixtureError(label + " has invalid envelope")
}

export function role(value: unknown, label: string): string {
  const text = assertString(value, label)
  if (ROLES.indexOf(text as (typeof ROLES)[number]) === -1) throw new FixtureError(label + " has invalid role")
  return text
}

export function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new FixtureError(label + " must be a list")
  return value.map((item, index) => assertString(item, label + " " + index))
}

export function unique(ids: string[], label: string): void {
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) throw new FixtureError(label + " has duplicate identifier")
    seen.add(id)
  }
}

export function enumValue(value: unknown, allowed: string[], label: string): string {
  const text = assertString(value, label)
  if (allowed.indexOf(text) === -1) throw new FixtureError(label + " has invalid enum")
  return text
}
