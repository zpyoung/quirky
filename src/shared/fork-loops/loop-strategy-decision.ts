import { z } from 'zod'
import { AgentIneligibleReasonSchema, type PoolMemberEligibility } from './loop-agent-eligibility'
import { LoopAgentStepSchema, type LoopAgentPlan, type LoopAgentStep } from './loop-agent-plan'
import { LOOP_NO_PROGRESS_ITERATIONS, type LoopConfig } from './loop-types'

/** An option that was passed over. `member` is set when it is about one agent. */
export const LoopStrategySkipSchema = z.object({
  step: LoopAgentStepSchema,
  member: z.string().optional(),
  reason: z.enum([
    ...AgentIneligibleReasonSchema.options,
    'level',
    'already-tried',
    'always-fresh',
    'reset-limit',
    'allowance-too-small'
  ])
})
export type LoopStrategySkip = z.infer<typeof LoopStrategySkipSchema>

export type LoopStrategyPauseDetail = 'changes-used-up' | 'approaches-tried' | 'no-eligible-agent'

export type LoopStrategyInput = {
  plan: Pick<LoopAgentPlan, 'exploration' | 'rotateEvery' | 'maxChanges'>
  /** See `startsFreshEachTime`. */
  startsFresh: boolean
  trigger: { kind: 'stalled' | 'low-value' } | { kind: 'scheduled'; settledSinceRotation: number }
  /** The member that works now. */
  current: string
  /** The loop's own agent first, then the pool in its order. */
  members: readonly { id: string; eligibility: PoolMemberEligibility }[]
  /** Counted over the whole loop. */
  changesUsed: number
  /** Steps since the last gain in this scope, oldest first. A failed one counts as tried. */
  tried: readonly { step: LoopAgentStep; from: string; to: string; failed: boolean }[]
  /** Null is no limit. */
  iterationsLeft: number | null
  resetsLeft: number | null
}

/** `keep` leaves what the loop already decided as it is, whether that was to go on or to pause. */
export type LoopStrategyDecision =
  | { kind: 'keep'; reason: 'level' | 'not-due' | 'changes-used-up' | 'reset-limit' }
  | { kind: 'change'; step: LoopAgentStep; to: string; skipped: LoopStrategySkip[] }
  | { kind: 'pause'; detail: LoopStrategyPauseDetail; skipped: LoopStrategySkip[] }

/**
 * Whether an iteration after one without progress gets a new session anyway, so ending one early
 * changes nothing. An adaptive handoff keeps a session only while it is getting somewhere, unless a
 * person has to agree first.
 */
export function startsFreshEachTime({
  handoff,
  resetApproval,
  sessionPolicy
}: Pick<LoopConfig, 'handoff' | 'resetApproval' | 'sessionPolicy'>): boolean {
  if (handoff?.policy === 'adaptive') {
    return resetApproval !== 'ask'
  }
  return handoff ? handoff.policy !== 'continue' : sessionPolicy === 'fresh'
}

/** Every other member in list order, starting after `current` and wrapping round. */
function membersAfter({ members, current }: LoopStrategyInput): LoopStrategyInput['members'] {
  const index = members.findIndex(({ id }) => id === current)
  return [...members.slice(index + 1), ...members.slice(0, index + 1)].filter(
    ({ id }) => id !== current
  )
}

function nextMember(
  input: LoopStrategyInput,
  tried: { worked: ReadonlySet<string>; failed: ReadonlySet<string> }
): { to: string | null; skipped: LoopStrategySkip[]; hasIneligible: boolean } {
  const skipped: LoopStrategySkip[] = []
  let hasIneligible = false
  for (const { id, eligibility } of membersAfter(input)) {
    if (!tried.worked.has(id) && !eligibility.eligible) {
      hasIneligible = true
      skipped.push(
        ...eligibility.reasons.map((reason) => ({ step: 'rotate' as const, member: id, reason }))
      )
    } else if (tried.worked.has(id) || tried.failed.has(id)) {
      skipped.push({ step: 'rotate', member: id, reason: 'already-tried' })
    } else {
      return { to: id, skipped, hasIneligible }
    }
  }
  return { to: null, skipped, hasIneligible }
}

function scheduledRotation(
  input: LoopStrategyInput,
  settledSinceRotation: number
): LoopStrategyDecision {
  const { plan, changesUsed, resetsLeft } = input
  if (plan.rotateEvery === undefined || settledSinceRotation < plan.rotateEvery) {
    return { kind: 'keep', reason: 'not-due' }
  }
  if (changesUsed >= plan.maxChanges) {
    return { kind: 'keep', reason: 'changes-used-up' }
  }
  if (resetsLeft === 0) {
    return { kind: 'keep', reason: 'reset-limit' }
  }
  const { to, skipped } = nextMember(input, { worked: new Set(), failed: new Set() })
  return to === null
    ? { kind: 'pause', detail: 'no-eligible-agent', skipped }
    : { kind: 'change', step: 'rotate', to, skipped }
}

/** Why the same agent can't get a new session now, or null. */
function resetSkip(input: LoopStrategyInput): LoopStrategySkip['reason'] | null {
  if (input.startsFresh) {
    return 'always-fresh'
  }
  if (input.tried.some(({ step, to }) => step === 'reset' && to === input.current)) {
    return 'already-tried'
  }
  return input.resetsLeft === 0 ? 'reset-limit' : null
}

function rotateSkip({
  plan,
  iterationsLeft,
  resetsLeft
}: LoopStrategyInput): LoopStrategySkip['reason'] | null {
  if (plan.exploration !== 'other-agents') {
    return 'level'
  }
  // fewer could never show whether the change helped
  if (iterationsLeft !== null && iterationsLeft < LOOP_NO_PROGRESS_ITERATIONS) {
    return 'allowance-too-small'
  }
  return resetsLeft === 0 ? 'reset-limit' : null
}

/**
 * The simplest step that is allowed and wasn't tried since the last gain: a new session, then a new
 * approach, then the next agent. The first matching rule wins, and nothing here repeats without a
 * gain in between, so agents can't take turns without end.
 */
export function chooseLoopStrategy(input: LoopStrategyInput): LoopStrategyDecision {
  const { plan, trigger, current, changesUsed, tried } = input
  if (trigger.kind === 'scheduled') {
    return scheduledRotation(input, trigger.settledSinceRotation)
  }
  if (plan.exploration === 'keep-going') {
    return { kind: 'keep', reason: 'level' }
  }
  if (changesUsed >= plan.maxChanges) {
    return { kind: 'pause', detail: 'changes-used-up', skipped: [] }
  }
  const skipped: LoopStrategySkip[] = []
  const noReset = resetSkip(input)
  if (noReset === null) {
    return { kind: 'change', step: 'reset', to: current, skipped }
  }
  skipped.push({ step: 'reset', member: current, reason: noReset })
  if (!tried.some(({ step, to }) => step === 'new-approach' && to === current)) {
    return { kind: 'change', step: 'new-approach', to: current, skipped }
  }
  skipped.push({ step: 'new-approach', member: current, reason: 'already-tried' })
  const noRotation = rotateSkip(input)
  if (noRotation !== null) {
    skipped.push({ step: 'rotate', reason: noRotation })
    return { kind: 'pause', detail: 'approaches-tried', skipped }
  }
  const next = nextMember(input, {
    worked: new Set(tried.flatMap(({ from, to, failed }) => (failed ? [from] : [from, to]))),
    failed: new Set(tried.flatMap(({ to, failed }) => (failed ? [to] : [])))
  })
  skipped.push(...next.skipped)
  if (next.to !== null) {
    return { kind: 'change', step: 'rotate', to: next.to, skipped }
  }
  return {
    kind: 'pause',
    detail: next.hasIneligible ? 'no-eligible-agent' : 'approaches-tried',
    skipped
  }
}
