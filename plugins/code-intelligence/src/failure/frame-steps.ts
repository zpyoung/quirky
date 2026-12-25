import type { AskedCondition } from '../behavior/retry-policy'
import type { FlowNode } from '../flow/indexed-modules'
import type { FailureCitation, StepNote } from './failure-contract'
import type { CallSite } from './flow-reach'
import { asksForWork, cancels, hasEffect, runsCallbacks, type ListedStep } from './listed-steps'
import { mayCompensate, undone } from './compensating-names'
import type { NestedEffects } from './nested-effects'
import type { DecidedStep, FailureCite } from './step-ledger'

/** A step of a frame, or an effect of a function that such a step runs. */
export type FrameStep = Omit<DecidedStep, 'conditions'> & {
  /** The step of the frame itself that leads to it. */
  root: { step: ListedStep; node: FlowNode; conditions: AskedCondition[] }
  through: string[]
  conditions: AskedCondition[]
  notes: StepNote[]
  compensates?: { name: string; cite: FailureCite }
}

function runsAnyway({ category }: FrameStep): boolean {
  return category === 'recovered' || category === 'affected' || category === 'independent'
}

/** The steps of one frame with the effects behind them, in the order they are written. */
export function frameSteps(decided: readonly DecidedStep[], effects: NestedEffects): FrameStep[] {
  return decided.flatMap((one): FrameStep[] => {
    const { node, step, category } = one
    const { module } = node
    const conditions = one.conditions.map((condition) => ({ module, condition }))
    const base = { ...one, root: { step, node, conditions }, notes: [] }
    const own: FrameStep[] =
      step.kind === 'call' && runsCallbacks(module, step.at)
        ? []
        : [{ ...base, through: [], conditions }]
    const nested = step.kind === 'call' ? effects.of({ module, at: step.at }) : []
    return [
      ...own,
      ...nested.map((effect): FrameStep => ({
        ...base,
        ...(category === 'recovered' && effect.open
          ? { category: 'affected', reason: 'depends_on_branch', assumptions: [] }
          : {}),
        node: effect.node,
        step: effect.step,
        through: effect.through,
        conditions: [...conditions, ...effect.conditions]
      }))
    ]
  })
}

/** What the failed step may or may not have done itself, as far as its code is in the index. */
export function ownEffects(
  failed: { node: FlowNode; step: ListedStep; cite: FailureCite },
  effects: NestedEffects
): FrameStep[] {
  const { node, step, cite } = failed
  return effects.of({ module: node.module, at: step.at }).map((effect) => ({
    category: 'unknown',
    reason: 'dependency_outcome_unknown',
    basis: [cite],
    assumptions: [],
    root: { step, node, conditions: [] },
    notes: [],
    ...effect
  }))
}

/** Marks what a reader has to look at: effects that stay, that repeat, and that may be undone. */
export function annotated(
  steps: readonly FrameStep[],
  failed: { name: string; call: CallSite; cite: FailureCite },
  isRepeated: (step: FrameStep) => boolean
): FrameStep[] {
  const { sequence } = failed.call.module.facts.calls[failed.call.at]!
  const isEarlier = ({ root, reason }: FrameStep) =>
    root.step.sequence < sequence || reason === 'started_alongside'
  const role: FailureCitation['role'] = 'step'
  const earlier = [
    ...steps
      .filter((one) => isEarlier(one) && one.category === 'independent')
      .map(({ step, node }) => ({
        name: step.name,
        cite: { module: node.module, range: step.range, role }
      })),
    { name: failed.name, cite: failed.cite }
  ]
  return steps.map((one) => {
    const { step, node, category } = one
    const { module } = node
    const effect = hasEffect(module, step)
    const before = isEarlier(one) && category !== 'unknown'
    const again = isRepeated(one)
    const repeated = before && effect && again
    const waits = category === 'stopped' || category === 'unreachable'
    const key = step.kind === 'call' ? module.facts.calls[step.at]!.repeatKey : undefined
    const undoes = !before && runsAnyway(one) && mayCompensate(step.name)
    const original = undoes ? undone(step.name, earlier) : null
    const notes: StepNote[] = [
      ...(before && effect ? (['effect_before_failure'] as const) : []),
      ...(repeated ? (['repeated'] as const) : []),
      ...(repeated && key === undefined && asksForWork(module, step)
        ? (['no_idempotency_evidence'] as const)
        : []),
      ...(waits && again ? (['retry_can_reach_it'] as const) : []),
      ...(undoes ? (['may_compensate'] as const) : []),
      ...(runsAnyway(one) && !before && cancels(module, step) ? (['cancels'] as const) : [])
    ]
    return { ...one, notes, ...(original ? { compensates: original } : {}) }
  })
}
