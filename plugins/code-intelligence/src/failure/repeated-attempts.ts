import type { FunctionSteps, Step } from '../behavior/function-steps'
import type { AskedCondition, RetryPolicies, RetryPolicy } from '../behavior/retry-policy'
import { encloses } from '../behavior/source-ranges'
import { siteAt } from '../flow/flow-edge'
import type { FlowNode } from '../flow/indexed-modules'
import { isWithin } from '../flow/region-tree'
import { BlockEndings } from './block-endings'
import type { FrameOutcome } from './failed-call'
import type { FailureRetry, FailureUnknown } from './failure-contract'
import type { FrameStep } from './frame-steps'
import { isTimer } from './listed-steps'
import type { FailureCite } from './step-ledger'

const WAITS = /^(?:sleep|delay|wait|pause|backoff)/i

export type FoundRetry = Pick<FailureRetry, 'form' | 'repeats' | 'attempts' | 'delay'> & {
  conditions: AskedCondition[]
  cites: FailureCite[]
  /** Steps before the failure that run again with it. */
  again: (step: FrameStep) => boolean
  unknowns: { reason: FailureUnknown['reason']; cite: FailureCite }[]
}

type Failed = { node: FlowNode; at: number; outcome: FrameOutcome; steps: readonly FrameStep[] }
type Limit = NonNullable<RetryPolicy['limit']>

function asCite({ module, range, role }: Limit['cites'][number]): FailureCite {
  return { module, range, role }
}

function attemptsOf(limit: Limit | null): FailureRetry['attempts'] {
  return limit
    ? { state: 'capped', value: limit.value, ...(limit.label ? { label: limit.label } : {}) }
    : { state: 'no_cap_found' }
}

function delayOf({ kind, ms }: RetryPolicy['delay']): FailureRetry['delay'] {
  return { state: kind, ...(ms === undefined ? {} : { ms }) }
}

/** Finds what runs the failed step again: a loop, a timer or its own handler. One round of each. */
export class RepeatedAttempts {
  constructor(
    private readonly steps: FunctionSteps,
    private readonly policies: RetryPolicies
  ) {}

  of(failed: Failed): FoundRetry[] {
    const loop = this.loop(failed)
    return [...(loop ? [loop] : []), ...this.timers(failed), ...this.handlers(failed)]
  }

  private failedStep({ node, at }: Failed): Step | undefined {
    return this.steps.of(node).find((step) => step.kind === 'call' && step.at === at)
  }

  private loop(failed: Failed): FoundRetry | null {
    const { node, outcome } = failed
    const { module } = node
    const { turn } = outcome
    const { regions, guards } = module.facts
    if (!turn) {
      return null
    }
    const { guard, range } = regions[turn.loop]!
    const conditions = this.nextTurn(node, turn)
    const { each, counted } = guard === null ? {} : guards[guard]!
    const limit = each ? null : this.policies.limitOf(conditions)
    const wait = this.wait(node, turn.loop)
    const cite: FailureCite = {
      module,
      range: guard === null ? range : guards[guard]!.range,
      role: 'condition'
    }
    const waited = wait && { module, range: wait.cites.at(-1)!.range, role: 'step' as const }
    return {
      form: 'loop',
      repeats: this.failedStep(failed)?.name ?? '',
      attempts: each ? { state: 'one_per_member' } : attemptsOf(limit),
      delay: wait ? delayOf(wait) : { state: 'none_found' },
      conditions,
      cites: [cite, ...(limit?.cites ?? []).map(asCite), ...(wait?.cites ?? []).map(asCite)],
      again: ({ root }) => isWithin(regions, root.step.region, turn.loop),
      unknowns: [
        ...(each ? [{ reason: 'may_repeat_for_another_item' as const, cite }] : []),
        ...(limit && !limit.proven && !counted
          ? [{ reason: 'limit_source_unproven' as const, cite: asCite(limit.cites.at(-1)!) }]
          : []),
        ...(waited && !wait.proven
          ? [{ reason: 'delay_source_unproven' as const, cite: waited }]
          : [])
      ]
    }
  }

  /** What has to hold after the failure for the loop to take another turn. */
  private nextTurn(
    node: FlowNode,
    { loop, from }: NonNullable<FrameOutcome['turn']>
  ): AskedCondition[] {
    const { module, symbol } = node
    const { regions } = module.facts
    const exits = new BlockEndings(module.facts, symbol).exits.filter(
      ({ ends, region }) => ends !== 'next_turn' && isWithin(regions, region, loop)
    )
    const outside = new Set(
      this.steps
        .conditions(module, { region: regions[loop]!.region, sequence: 0 }, [])
        .map(({ key, holds }) => `${key} ${holds}`)
    )
    return this.steps
      .conditions(module, { region: from, sequence: Infinity }, exits)
      .filter(({ key, holds, kind }) => kind !== 'catch' && !outside.has(`${key} ${holds}`))
      .map((condition) => ({ module, condition }))
  }

  /** How long a turn of a loop pauses, or null when nothing in it looks like a pause. */
  private wait({ module }: FlowNode, loop: number): RetryPolicy['delay'] | null {
    const { calls, regions } = module.facts
    const { range } = regions[loop]!
    const at = calls.findIndex((call, index) => {
      const target = module.target(module.links.calls[index]!.target)
      const name = target.to === 'symbol' ? target.symbol : call.target.members.at(-1)
      const queued = isTimer(module, { kind: 'call', at: index })
      // A timer that only ends a slow request is no pause. One that settles a promise is.
      const settles =
        queued &&
        calls.some(
          ({ kind, target: made, range: around }) =>
            kind === 'new' &&
            made.to === 'global' &&
            made.members[0] === 'Promise' &&
            encloses(around, call.range)
        )
      return encloses(range, call.range) && (settles || WAITS.test(name ?? ''))
    })
    return at === -1 ? null : this.policies.delay({ module, symbol: calls[at]!.owner }, at)
  }

  private timers({ node, steps }: Failed): FoundRetry[] {
    return steps.flatMap((found): FoundRetry[] => {
      const { node: around, step, category, conditions } = found
      const runs = category === 'recovered' || category === 'affected'
      const policy =
        runs && isTimer(around.module, step) ? this.policies.leadingTo(around, step.at, node) : null
      if (!policy) {
        return []
      }
      const limit = policy.limit ?? this.policies.limitOf(conditions)
      const { delay } = policy
      const cite = asCite(policy.timer)
      return [
        {
          form: 'timer',
          repeats: siteAt(node).symbol ?? '',
          attempts: attemptsOf(limit),
          delay: delayOf(delay),
          conditions: [...conditions, ...policy.conditions],
          cites: [cite, ...(limit?.cites ?? []).map(asCite), ...delay.cites.map(asCite)],
          again: () => true,
          unknowns: [
            ...(limit && !limit.proven
              ? [{ reason: 'limit_source_unproven' as const, cite: asCite(limit.cites.at(-1)!) }]
              : []),
            ...(delay.proven ? [] : [{ reason: 'delay_source_unproven' as const, cite }]),
            ...(policy.byName ? [{ reason: 'dispatch_not_resolved' as const, cite }] : [])
          ]
        }
      ]
    })
  }

  private handlers(failed: Failed): FoundRetry[] {
    const first = this.failedStep(failed)
    return failed.steps.flatMap(({ node, step, category, conditions }): FoundRetry[] =>
      first &&
      step.kind === 'call' &&
      step.key === first.key &&
      step.name === first.name &&
      (category === 'recovered' || category === 'affected')
        ? [
            {
              form: 'handler',
              repeats: step.name,
              attempts: { state: 'once' },
              delay: { state: 'none_found' },
              conditions,
              cites: [{ module: node.module, range: step.range, role: 'step' }],
              again: () => false,
              unknowns: []
            }
          ]
        : []
    )
  }
}
