import { isTrajectoryUnknown } from '../../packages/plugin-sdk/trajectory'
import { isContextReset, isIntervention, type ShadowAction } from './shadow-actions'
import {
  isSupportedWithHighConfidence,
  isUsedUp,
  SPENDING_LIMITS,
  valueOf,
  type ShadowFacts
} from './shadow-evidence'
import type { ShadowCost, ShadowSnapshot } from './shadow-snapshot'

export type ShadowVeto = { source: 'host' | 'policy'; code: string }

export type ShadowActionCost = ShadowCost & {
  basis: 'host_estimate' | 'last_turn' | 'retention_projection' | 'no_model_call' | 'none'
}

export function estimateCost(
  action: ShadowAction,
  { prefix, snapshot }: ShadowFacts
): ShadowActionCost {
  const { inputs } = snapshot
  const estimate = action === 'abstain' ? null : valueOf(inputs, 'capabilities')?.[action]?.estimate
  if (estimate && !isTrajectoryUnknown(estimate)) {
    return { ...estimate, basis: 'host_estimate' }
  }
  if (action === 'continue' || action === 'change_approach') {
    return { ...prefix.lastTurnCost, basis: 'last_turn' }
  }
  const retention = valueOf(inputs, 'retention')
  if (
    action === 'fresh_context' &&
    retention?.suggestion === 'fresh_handoff' &&
    !isTrajectoryUnknown(retention.projected)
  ) {
    return { ...retention.projected, basis: 'retention_projection' }
  }
  const unknown = { unknown: 'not_reported' }
  return isIntervention(action)
    ? { tokens: unknown, money: unknown, basis: 'none' }
    : { tokens: 0, money: { unknown: 'no_currency' }, basis: 'no_model_call' }
}

function budgetVetoes(action: ShadowAction, cost: ShadowActionCost, facts: ShadowFacts): string[] {
  if (action !== 'continue' && !isIntervention(action)) {
    return []
  }
  const budget = valueOf(facts.snapshot.inputs, 'budget')
  if (facts.exhausted) {
    return ['budget_exhausted']
  }
  const codes: string[] = []
  const { tokens, money } = cost
  const remaining = budget?.remaining
  const isOver =
    (typeof tokens === 'number' &&
      typeof remaining?.tokens === 'number' &&
      tokens > remaining.tokens) ||
    (!isTrajectoryUnknown(money) &&
      money.currency === budget?.currency &&
      typeof remaining?.costMicros === 'number' &&
      money.micros > remaining.costMicros)
  if (isOver) {
    codes.push('exceeds_budget')
  }
  if (!isIntervention(action)) {
    return codes
  }
  if (!remaining || SPENDING_LIMITS.some((name) => isTrajectoryUnknown(remaining[name]))) {
    codes.push('budget_unknown')
  }
  if (isContextReset(action)) {
    if (isUsedUp(remaining?.resets)) {
      codes.push('resets_exhausted')
    } else if (remaining && isTrajectoryUnknown(remaining.resets)) {
      codes.push('resets_unknown')
    }
  }
  return codes
}

function checkpointVetoes({ inputs }: ShadowSnapshot): string[] {
  if (isTrajectoryUnknown(inputs.checkpoint)) {
    return ['checkpoint_unknown']
  }
  const checkpoint = inputs.checkpoint.value
  if (!checkpoint) {
    return ['no_checkpoint']
  }
  return [
    ...(checkpoint.verified === true ? [] : ['checkpoint_unverified']),
    ...(checkpoint.objectiveRevision === valueOf(inputs, 'objective')?.revision
      ? []
      : ['checkpoint_other_objective'])
  ]
}

function guidanceVetoes({ ladder, findings, snapshot }: ShadowFacts): string[] {
  const { inputs, subject } = snapshot
  const matching = (valueOf(inputs, 'guidance') ?? []).filter(
    ({ attempt, objectiveRevision, signal }) =>
      attempt === subject.attempt &&
      objectiveRevision === valueOf(inputs, 'objective')?.revision &&
      findings.some((finding) => finding.signal === signal)
  )
  return ladder.length === 0
    ? []
    : [
        ...(matching.some(({ delivered }) => delivered === true) ? ['already_advised'] : []),
        ...(matching.some(({ delivered }) => isTrajectoryUnknown(delivered))
          ? ['advice_unknown']
          : []),
        ...(matching.some(({ suppressed }) => suppressed.length > 0) ? ['guidance_suppressed'] : [])
      ]
}

function capabilityVetoes(action: ShadowAction, { inputs }: ShadowSnapshot): ShadowVeto[] {
  const capability = action === 'abstain' ? null : valueOf(inputs, 'capabilities')?.[action]
  const supported = capability?.supported
  const vetoes: ShadowVeto[] = (capability?.vetoes ?? []).map((code) => ({ source: 'host', code }))
  if (supported === false) {
    vetoes.push({ source: 'policy', code: 'unsupported' })
  } else if (isIntervention(action) && supported !== true) {
    vetoes.push({ source: 'policy', code: 'capability_unknown' })
  }
  return vetoes
}

function policyVetoes(action: ShadowAction, cost: ShadowActionCost, facts: ShadowFacts): string[] {
  const { asOf, inputs } = facts.snapshot
  const codes: string[] = []
  if (facts.stops.length > 0) {
    codes.push('user_stopped')
  }
  if (facts.prefix.settledBy) {
    codes.push('attempt_settled')
  }
  if (action === 'wait' && facts.waits.length === 0) {
    codes.push('nothing_to_wait_for')
  }
  const cooling = valueOf(inputs, 'cooldowns')?.some(
    (cooldown) =>
      cooldown.action === action &&
      (typeof cooldown.until !== 'string' || Date.parse(cooldown.until) > Date.parse(asOf.at))
  )
  if (cooling) {
    codes.push('cooldown')
  }
  codes.push(...budgetVetoes(action, cost, facts))
  if (!isIntervention(action) && action !== 'escalate') {
    return codes
  }
  if (facts.steers.length > 0) {
    codes.push('user_steering')
  } else if (isTrajectoryUnknown(inputs.steering)) {
    codes.push('steering_unknown')
  }
  if (facts.waits.length > 0) {
    codes.push('active_wait')
  } else if (isTrajectoryUnknown(inputs.waits)) {
    codes.push('waits_unknown')
  }
  if (isTrajectoryUnknown(inputs.cooldowns)) {
    codes.push('cooldowns_unknown')
  }
  if (action === 'escalate') {
    return facts.ladder.length > 0 || facts.exhausted ? codes : [...codes, 'no_supporting_finding']
  }
  if (!facts.ladder.includes(action)) {
    codes.push('no_supporting_finding')
  }
  if (isContextReset(action) && !isSupportedWithHighConfidence(action, facts)) {
    codes.push('needs_high_confidence')
  }
  if (action === 'checkpoint_recovery') {
    codes.push(...checkpointVetoes(facts.snapshot))
  }
  return action === 'change_approach' ? [...codes, ...guidanceVetoes(facts)] : codes
}

/** Every reason this action can't be taken now. Abstaining is always possible. */
export function vetoAction(
  action: ShadowAction,
  cost: ShadowActionCost,
  facts: ShadowFacts
): ShadowVeto[] {
  return action === 'abstain'
    ? []
    : [
        ...capabilityVetoes(action, facts.snapshot),
        ...policyVetoes(action, cost, facts).map((code): ShadowVeto => ({ source: 'policy', code }))
      ]
}
