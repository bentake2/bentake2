import { neutralize } from "./text"
import type { ActionProposal, ConditionResult, Envelope } from "./model"

export function envText(value: Envelope | string): string {
  if (typeof value === "string") return neutralize(value)
  if (value.state === "value") return neutralize(value.value)
  if (value.state === "unresolved") return "unresolved (" + value.decisionId + ")"
  return value.state
}

export function lines(title: string, body: string[]): string {
  return ["# " + title, "", ...body, ""].join("\n")
}

export function bullet(items: string[]): string[] {
  return items.map((item) => "- " + item)
}

export function conditionBlock(items: ConditionResult[]): string[] {
  return items.map((item) => {
    const evidence = item.evidenceIds.length > 0 ? item.evidenceIds.join(", ") : "none"
    return "- " + item.name + ": " + item.result + " (" + neutralize(item.reason) + "; evidence " + evidence + ")"
  })
}

export function actionBlock(actions: ActionProposal[]): string[] {
  if (actions.length === 0) return ["No actions were generated."]
  return actions.map((action) =>
    [
      "- id " + action.actionId,
      "  rule " + action.ruleId,
      "  source " + action.sourceType + " " + action.sourceId,
      "  track " + action.track,
      "  severity " + action.severity,
      "  complexity " + action.complexity,
      "  acceptance " + neutralize(action.acceptanceCriteria),
      "  evidence " + action.evidenceIds.join(", "),
    ].join("\n"),
  )
}
