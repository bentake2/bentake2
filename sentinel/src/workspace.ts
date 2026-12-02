import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { run, type RunResult } from "./engine"
import { tripwire } from "./text"

export const WORKSPACE_SCHEMA = "sentinel.workspace.v0.2.p1"

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/
const FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/
const FORBIDDEN_KEYS = ["score", "rank", "healthIndex", "healthindex", "inactivity", "employeeScore", "employeescore"]

export interface WorkspaceSaveResult {
  ok: boolean
  errors: string[]
  workspaceId: string
  eventCount: number
}

export interface WorkspaceResumeResult extends RunResult {
  resumed: boolean
  recomputed: boolean
  workspaceId: string
}

interface SnapshotEvent {
  seq: number
  kind: "source_snapshot"
  fixtureId: string
  files: Record<string, unknown>
  absent: string[]
}

interface ResumeEvent {
  seq: number
  kind: "resume_recorded"
  runId: string
  derived: true
}

type JournalEvent = SnapshotEvent | ResumeEvent

interface Journal {
  schema: string
  fictional: true
  recordClass: "local_fictional"
  archive: false
  gate: "open"
  workspaceId: string
  events: JournalEvent[]
}

export function defaultWorkspaceRoot(): string {
  return path.resolve(__dirname, "..", "workspaces")
}

export function saveSnapshot(root: string, workspaceId: string, fixtureDir: string): WorkspaceSaveResult {
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    const packed = readFixtureFiles(fixtureDir)
    const manifest = packed.files["manifest.json"] as { fixtureId?: unknown }
    const journal = loadOrCreate(file, id)
    const event: SnapshotEvent = {
      seq: journal.events.length + 1,
      kind: "source_snapshot",
      fixtureId: typeof manifest.fixtureId === "string" ? manifest.fixtureId : id,
      files: packed.files,
      absent: packed.absent,
    }
    journal.events.push(event)
    commit(file, journal)
    return { ok: true, errors: [], workspaceId: id, eventCount: journal.events.length }
  } catch (error) {
    return { ok: false, errors: [messageOf(error)], workspaceId, eventCount: 0 }
  }
}

export function resumeWorkspace(root: string, workspaceId: string, outRoot: string, runId?: string): WorkspaceResumeResult {
  const empty: WorkspaceResumeResult = {
    ok: false,
    errors: [],
    opened: [],
    outDir: "",
    runId: runId || "",
    stoppingPoint: "rejected",
    unresolved: [],
    files: [],
    resumed: false,
    recomputed: false,
    workspaceId,
  }
  try {
    const id = assertId(workspaceId)
    const file = workspaceFile(root, id)
    const journal = loadExisting(file, id)
    const snapshot = latestSnapshot(journal)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentinel-workspace-"))
    materialize(dir, snapshot.files, snapshot.absent)
    const result = run({ fixtureDir: dir, outRoot, runId: runId || "resume-" + id })
    if (!result.ok) {
      return { ...empty, ...result, workspaceId: id, resumed: true, recomputed: false }
    }
    journal.events.push({
      seq: journal.events.length + 1,
      kind: "resume_recorded",
      runId: result.runId,
      derived: true,
    })
    commit(file, journal)
    return { ...result, resumed: true, recomputed: true, workspaceId: id }
  } catch (error) {
    return { ...empty, errors: [messageOf(error)] }
  }
}

export function listWorkspaces(root: string): string[] {
  const base = safeRoot(root)
  if (!fs.existsSync(base)) return []
  const names: string[] = []
  for (const name of fs.readdirSync(base)) {
    if (!ID_PATTERN.test(name)) continue
    const dir = path.join(base, name)
    if (!fs.statSync(dir).isDirectory()) continue
    const file = path.join(dir, "workspace.json")
    if (fs.existsSync(file) || fs.existsSync(file + ".bak")) names.push(name)
  }
  return names.sort()
}

function assertId(workspaceId: string): string {
  if (!ID_PATTERN.test(workspaceId) || workspaceId.indexOf("..") !== -1) {
    throw new Error("workspace id is not safe")
  }
  return workspaceId
}

function safeRoot(root: string): string {
  if (root.indexOf("\0") !== -1) throw new Error("workspace root is not authorized")
  const resolved = path.resolve(root)
  if (resolved === path.resolve("/")) throw new Error("workspace root is not authorized")
  return resolved
}

function workspaceFile(root: string, workspaceId: string): string {
  const base = safeRoot(root)
  const dir = path.resolve(base, workspaceId)
  const relative = path.relative(base, dir)
  if (relative !== workspaceId || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("workspace path escapes the workspace root")
  }
  return path.join(dir, "workspace.json")
}

function readFixtureFiles(fixtureDir: string): { files: Record<string, unknown>; absent: string[] } {
  const root = path.resolve(fixtureDir)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error("fixture directory is missing")
  const manifest = readJsonInside(root, "manifest.json")
  if (!isRecord(manifest) || manifest.fictional !== true) throw new Error("fixture is not fictional")
  if (!isRecord(manifest.files)) throw new Error("manifest files missing")
  const files: Record<string, unknown> = { "manifest.json": manifest }
  const absent: string[] = []
  for (const key of Object.keys(manifest.files)) {
    const rel = manifest.files[key]
    if (typeof rel !== "string") throw new Error("manifest path is invalid")
    assertFileName(rel)
    const full = path.resolve(root, rel)
    if (path.relative(root, full) !== rel) throw new Error("fixture path escapes the fixture directory")
    if (!fs.existsSync(full)) {
      absent.push(rel)
      continue
    }
    files[rel] = readJsonInside(root, rel)
  }
  rejectForbidden(files)
  return { files, absent }
}

function assertFileName(rel: string): void {
  if (!FILE_PATTERN.test(rel) || rel.indexOf("..") !== -1 || path.isAbsolute(rel)) {
    throw new Error("fixture path escapes the fixture directory")
  }
}

function readJsonInside(root: string, rel: string): unknown {
  assertFileName(rel)
  const resolved = path.resolve(root, rel)
  const relative = path.relative(root, resolved)
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("fixture path escapes the fixture directory")
  const parsed = JSON.parse(fs.readFileSync(resolved, "utf8")) as unknown
  tripwire(parsed)
  return parsed
}

function loadOrCreate(file: string, workspaceId: string): Journal {
  if (!fs.existsSync(file) && !fs.existsSync(file + ".bak")) {
    return blank(workspaceId)
  }
  return loadExisting(file, workspaceId)
}

function loadExisting(file: string, workspaceId: string): Journal {
  const journal = readJournal(file)
  if (journal.workspaceId !== workspaceId) throw new Error("workspace id does not match the file")
  return journal
}

function readJournal(file: string): Journal {
  const primary = readRecoverable(file)
  if (primary) return primary
  const backup = readRecoverable(file + ".bak")
  if (backup) return backup
  throw new Error("workspace cannot be recovered")
}

function readRecoverable(file: string): Journal | null {
  if (!fs.existsSync(file)) return null
  try {
    return parseJournal(fs.readFileSync(file, "utf8"))
  } catch (error) {
    if (error instanceof Error && error.message === "tripwire rejected a fixture value") throw error
    return null
  }
}

function parseJournal(raw: string): Journal {
  const parsed = JSON.parse(raw) as unknown
  tripwire(parsed)
  rejectForbidden(parsed)
  if (!isRecord(parsed)) throw new Error("workspace is malformed")
  if (parsed.schema !== WORKSPACE_SCHEMA) throw new Error("workspace schema is invalid")
  if (parsed.fictional !== true) throw new Error("workspace is not fictional")
  if (parsed.recordClass !== "local_fictional") throw new Error("workspace record class is invalid")
  if (parsed.archive !== false) throw new Error("workspace is not an archive")
  if (parsed.gate !== "open") throw new Error("workspace gate is not open")
  if (typeof parsed.workspaceId !== "string") throw new Error("workspace id is missing")
  assertId(parsed.workspaceId)
  if (!Array.isArray(parsed.events)) throw new Error("workspace events are missing")
  const events = parsed.events.map((event, index) => parseEvent(event, index + 1))
  return {
    schema: WORKSPACE_SCHEMA,
    fictional: true,
    recordClass: "local_fictional",
    archive: false,
    gate: "open",
    workspaceId: parsed.workspaceId,
    events,
  }
}

function parseEvent(value: unknown, expectedSeq: number): JournalEvent {
  if (!isRecord(value) || value.seq !== expectedSeq) throw new Error("workspace event sequence is invalid")
  if (value.kind === "source_snapshot") {
    if (typeof value.fixtureId !== "string" || !isRecord(value.files) || !isRecord(value.files["manifest.json"]) || !Array.isArray(value.absent)) {
      throw new Error("workspace snapshot is invalid")
    }
    const absent = value.absent.map((item) => {
      if (typeof item !== "string") throw new Error("workspace snapshot is invalid")
      assertFileName(item)
      return item
    })
    rejectForbidden(value.files)
    return { seq: expectedSeq, kind: "source_snapshot", fixtureId: value.fixtureId, files: value.files, absent }
  }
  if (value.kind === "resume_recorded" && value.derived === true && typeof value.runId === "string") {
    return { seq: expectedSeq, kind: "resume_recorded", runId: value.runId, derived: true }
  }
  throw new Error("workspace event is invalid")
}

function latestSnapshot(journal: Journal): SnapshotEvent {
  let snapshot: SnapshotEvent | null = null
  for (const event of journal.events) {
    if (event.kind === "source_snapshot") snapshot = event
  }
  if (!snapshot) throw new Error("workspace has no source snapshot")
  return snapshot
}

function materialize(dir: string, files: Record<string, unknown>, absent: string[]): void {
  fs.mkdirSync(dir, { recursive: true })
  for (const name of absent) {
    const full = path.resolve(dir, name)
    if (fs.existsSync(full)) fs.rmSync(full, { recursive: true, force: true })
  }
  for (const name of Object.keys(files)) {
    if (!FILE_PATTERN.test(name)) throw new Error("workspace snapshot path is invalid")
    const full = path.resolve(dir, name)
    const relative = path.relative(dir, full)
    if (relative !== name || relative.startsWith("..")) throw new Error("workspace snapshot path is invalid")
    fs.writeFileSync(full, JSON.stringify(files[name], null, 2) + "\n")
  }
}

function blank(workspaceId: string): Journal {
  return {
    schema: WORKSPACE_SCHEMA,
    fictional: true,
    recordClass: "local_fictional",
    archive: false,
    gate: "open",
    workspaceId,
    events: [],
  }
}

function commit(file: string, journal: Journal): void {
  rejectForbidden(journal)
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = file + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify(journal, null, 2) + "\n")
  fs.renameSync(tmp, file)
  fs.writeFileSync(file + ".bak", fs.readFileSync(file, "utf8"))
}

function rejectForbidden(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) rejectForbidden(item)
    return
  }
  if (!isRecord(value)) return
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.indexOf(key) !== -1 || FORBIDDEN_KEYS.indexOf(key.toLowerCase()) !== -1) {
      throw new Error("workspace field is not allowed")
    }
    rejectForbidden(value[key])
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "workspace failed"
}
