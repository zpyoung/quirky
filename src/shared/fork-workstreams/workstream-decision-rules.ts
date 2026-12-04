import { ruleApplies, ruleIsConfirmed } from '../avatar/avatar-rules'
import type { AvatarRule } from '../avatar/avatar-types'
import type { Decision, WorkstreamLiaison } from './workstream-decision-types'
import type { Workstream } from './workstream-types'

/**
 * True only when the precedent is an earlier user answer or a live standing rule in this same
 * workstream, or an avatar rule the caller passes that you confirmed, that applies to this
 * workstream, and that authorizes rather than only narrows.
 */
export function precedentAllows(
  record: Workstream,
  decision: Decision,
  precedentId: string,
  avatarRules: readonly AvatarRule[] = []
): boolean {
  if (precedentId === decision.id) {
    return false
  }
  const decisions = record.decisions ?? []
  const rules = record.rules ?? []
  const precedent = decisions.find((candidate) => candidate.id === precedentId)
  if (precedent) {
    return (
      precedent.settlement?.by === 'user' && precedent.retired === false && precedent.floor === null
    )
  }
  const rule = rules.find((candidate) => candidate.id === precedentId)
  if (rule !== undefined) {
    return rule.removedAt === null
  }
  const avatarRule = avatarRules.find((candidate) => candidate.id === precedentId)
  return (
    avatarRule !== undefined &&
    ruleIsConfirmed(avatarRule) &&
    (avatarRule.kind === 'judgment' || avatarRule.action?.effect === 'allow') &&
    ruleApplies(avatarRule, { workstreamId: record.id, repoId: null, projectId: null })
  )
}

/** Numbers are never reused, so a dropped decision does not free its number. */
export function nextDecisionNumber(record: Workstream): number {
  let highest = 0
  for (const decision of record.decisions ?? []) {
    highest = Math.max(highest, decision.number)
  }
  return highest + 1
}

export function decisionsInBatch(record: Workstream, batchId: string): Decision[] {
  return (record.decisions ?? []).filter((decision) => decision.batchId === batchId)
}

/** Where a new decision goes: the liaison only when it is enabled and not stopped. */
export function liaisonRouting(record: Workstream): 'liaison' | 'fallback' {
  const liaison: WorkstreamLiaison | null = record.liaison ?? null
  return record.settings.liaisonEnabled === true && liaison !== null && liaison.state !== 'stopped'
    ? 'liaison'
    : 'fallback'
}
