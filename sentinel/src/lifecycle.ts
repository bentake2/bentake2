import * as fs from "fs"
import * as path from "path"
import { ALLOWED } from "./engine"
import { proposalId } from "./ids"
import { tripwire } from "./text"

export const POLICY_VERSION = "sentinel.policy.v0.1"
export const REQUEST_PATTERN = /^req-[a-f0-9]{16,32}$/

const GATED_FILES = ["cases.json", "jira.json", "tags.json", "duplicates.json", "status.json", "contributions.json", "history.json"]

export interface ProfileRecord {
  profileId: string
  agencyId: string
  purpose: string
}

export interface ClockFace {
  activatedAt: string
  initialAssessmentAsOf: string
  progressReportAsOf: string
  closureAssessmentAsOf: string
  finalReportAsOf: string
  standingAsOf: string
}

export interface StoredDecision {
  action: string
  actId: string
  at: string
  outcome: "applied" | "refused"
  replay: boolean
  targetType: string
  targetId: string | null
}

export interface ActivityTarget {
  id: string
  targetType: string
  evidenceIds: string[]
}

export interface Activity {
  action: string
  available: boolean
  reason: string
  roles: string[]
  targetType: string
  targets: ActivityTarget[]
}

export function loadProfiles(): ProfileRecord[] {
  const file = path.resolve(__dirname, "..", "profiles.json")
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown
  if (!Array.isArray(parsed)) throw new Error("profile catalog is invalid")
  return parsed.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("profile catalog is invalid")
    const record = item as Record<string, unknown>
    if (typeof record.profileId !== "string" || typeof record.agencyId !== "string" || typeof record.purpose !== "string") {
      throw new Error("profile catalog is invalid")
    }
    tripwire(record.purpose)
    return { profileId: record.profileId, agencyId: record.agencyId, purpose: record.purpose }
  })
}

export function profileFor(profileId: string): ProfileRecord | null {
  return loadProfiles().filter((item) => item.profileId === profileId)[0] || null
}

export function gatedFile(name: string): boolean {
  return GATED_FILES.indexOf(name) !== -1
}

export function addSeconds(stamp: string, seconds: number): string {
  const offset = stamp.endsWith("Z") ? "Z" : stamp.slice(-6)
  const utc = Date.parse(stamp) + seconds * 1000
  if (Number.isNaN(utc)) throw new Error("fictional clock is invalid")
  if (offset === "Z") return new Date(utc).toISOString().replace(/\.\d{3}Z$/, "Z")
  const sign = offset[0] === "-" ? -1 : 1
  const shift = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6))) * 60000
  return new Date(utc + shift).toISOString().replace(/\.\d{3}Z$/, "") + offset
}

export function allocateFictionalTime(action: string, clock: ClockFace, decisions: StoredDecision[], evidenceAt: string): string {
  const last = latestTime(decisions)
  if (action === "manual_activation") return clock.activatedAt
  if (action === "identity_confirmation" || action === "urgent_handoff_acceptance") {
    return within(latest(evidenceAt, clock.activatedAt, after(last)), clock.initialAssessmentAsOf)
  }
  if (action === "formal_escalation_approval") {
    return within(latest(addSeconds(clock.initialAssessmentAsOf, 1), after(last), evidenceAt), clock.progressReportAsOf)
  }
  if (action === "technical_disposition_review" || action === "satisfaction_review" || action === "stakeholder_agreement") {
    return within(latest(addSeconds(clock.closureAssessmentAsOf, 1), after(last), evidenceAt), addSeconds(clock.finalReportAsOf, -1))
  }
  if (action === "closure") {
    const ready = reviewsApplied(decisions)
    if (!ready) {
      const floor = latest(after(last), evidenceAt)
      if (Date.parse(floor) <= Date.parse(clock.closureAssessmentAsOf)) return clock.closureAssessmentAsOf
      return within(floor, addSeconds(clock.finalReportAsOf, -2))
    }
    if (last && Date.parse(last) >= Date.parse(clock.finalReportAsOf)) {
      throw new Error("fictional clock has no room in this reporting window")
    }
    return clock.finalReportAsOf
  }
  if (action === "standing_determination") {
    if (last && Date.parse(last) > Date.parse(clock.standingAsOf)) throw new Error("fictional clock has no room in this reporting window")
    return clock.standingAsOf
  }
  return within(latest(after(last), evidenceAt, addSeconds(clock.progressReportAsOf, 1)), addSeconds(clock.finalReportAsOf, -3))
}

export function orderByTimeAndId<T extends { at: string; actId: string }>(acts: T[]): T[] {
  return acts.slice().sort((left, right) => Date.parse(left.at) - Date.parse(right.at) || left.actId.localeCompare(right.actId))
}

export function describeActivities(input: {
  profileReady: boolean
  activated: boolean
  identified: boolean
  formal: boolean
  handoffWritten: boolean
  handoffAccepted: boolean
  conversationId: string
  messageIds: string[]
  candidateId: string
  qualificationId: string
  handoffId: string
  reviews: string[]
  closureApplied: boolean
  standingApplied: boolean
  caseTargets: ActivityTarget[]
  actionTargets: ActivityTarget[]
  leadTarget: ActivityTarget | null
  supportTarget: ActivityTarget | null
}): Activity[] {
  const activities: Activity[] = []
  const roles = (action: string) => (ALLOWED[action] || []).slice()
  const one = (action: string, available: boolean, reason: string, targetType: string, targets: ActivityTarget[]) => {
    activities.push({ action, available, reason, roles: roles(action), targetType, targets })
  }
  if (!input.profileReady) {
    one("manual_activation", false, "Select a fictional evidence profile before activation.", "conversation", [])
    return activities
  }
  one(
    "manual_activation",
    !input.activated && input.messageIds.length > 0,
    input.activated ? "Activation is already recorded." : "Activation uses the conversation only.",
    "conversation",
    input.messageIds.length ? [{ id: input.conversationId, targetType: "conversation", evidenceIds: [input.messageIds[0]] }] : [],
  )
  one(
    "identity_confirmation",
    input.activated && !input.identified && input.candidateId.length > 0,
    input.identified ? "Identity is already confirmed." : input.activated ? "Confirm the fictional candidate. Selecting the profile did not confirm it." : "Activation comes first.",
    "identity",
    input.candidateId ? [{ id: input.candidateId, targetType: "identity", evidenceIds: [input.candidateId] }] : [],
  )
  one(
    "urgent_handoff_acceptance",
    input.identified && input.handoffWritten && !input.handoffAccepted,
    !input.handoffWritten
      ? "No conversation handoff was generated."
      : input.handoffAccepted
        ? "Handoff acceptance is already recorded."
        : input.identified
          ? "The handoff was generated from the conversation before identity confirmation. Recording acceptance does not open Salesforce or Jira."
          : "The handoff is already generated from conversation messages. The engine records acceptance after identity confirmation, and acceptance is not a qualification step.",
    "handoff",
    input.handoffId ? [{ id: input.handoffId, targetType: "handoff", evidenceIds: input.messageIds.slice(0, 1) }] : [],
  )
  one(
    "formal_escalation_approval",
    input.identified && !input.formal,
    input.formal ? "Formal approval is already recorded." : "Formal approval comes after identity confirmation and after the initial assessment cutoff.",
    "qualification",
    [{ id: "", targetType: "qualification", evidenceIds: [input.qualificationId] }],
  )
  if (input.formal && input.leadTarget) {
    one("lead_acceptance", true, "Accept the fictional stakeholder proposal.", "owner", [input.leadTarget])
  }
  if (input.formal && input.supportTarget) {
    one("support_acceptance", true, "Technical Support acceptance does not confirm Engineering.", "owner", [input.supportTarget])
  }
  if (input.formal && input.caseTargets.length) {
    one("ownership_acceptance", true, "Accept a null-owner escalation case or a generated action.", "case", input.caseTargets)
  }
  if (input.formal && input.actionTargets.length) {
    one("ownership_acceptance", true, "Accept a generated escalation action.", "action", input.actionTargets)
  }
  for (const review of ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"]) {
    if (!input.formal) continue
    const done = input.reviews.indexOf(review) !== -1
    one(review, !done, done ? "This review is already recorded." : "The review is after the readiness cutoff. A satisfaction review does not by itself establish satisfaction.", "qualification", [
      { id: "", targetType: "qualification", evidenceIds: [input.qualificationId] },
    ])
  }
  if (input.formal && !input.closureApplied) {
    one("closure", true, "The engine applies or blocks this attempt. A blocked attempt stays blocked.", "qualification", [
      { id: "", targetType: "qualification", evidenceIds: [input.qualificationId] },
    ])
  }
  if (input.closureApplied && !input.standingApplied) {
    one("standing_determination", true, "Standing is a separate act after an applied closure.", "qualification", [
      { id: "", targetType: "qualification", evidenceIds: [input.qualificationId] },
    ])
  }
  return activities
}

export function handoffIdFor(conversationId: string): string {
  return proposalId("handoff", "urgent", conversationId, "none")
}

export function ownerProposal(role: string): string {
  return proposalId("owner", role, "ownership", "none")
}

function reviewsApplied(decisions: StoredDecision[]): boolean {
  const names = ["technical_disposition_review", "satisfaction_review", "stakeholder_agreement"]
  return names.every((name) => decisions.some((item) => item.replay && item.outcome === "applied" && item.action === name))
}

function latestTime(decisions: StoredDecision[]): string {
  let last = ""
  for (const item of decisions) {
    if (!last || Date.parse(item.at) > Date.parse(last)) last = item.at
  }
  return last
}

function after(stamp: string): string {
  return stamp ? addSeconds(stamp, 1) : ""
}

function latest(...stamps: string[]): string {
  let best = ""
  for (const stamp of stamps) {
    if (!stamp) continue
    if (!best || Date.parse(stamp) > Date.parse(best)) best = stamp
  }
  return best
}

function within(stamp: string, end: string): string {
  if (!stamp) throw new Error("fictional clock is invalid")
  if (Date.parse(stamp) > Date.parse(end)) throw new Error("fictional clock has no room in this reporting window")
  return stamp
}
