import type { FunctionSteps, Step } from '../behavior/function-steps'
import type { AskedCondition, RetryPolicies, RetryPolicy } from '../behavior/retry-policy'
import { encloses } from '../behavior/source-ranges'
import { siteAt } from '../flow/flow-edge'
import type { SourceRange } from '../extraction/module-facts'
import type { FlowNode } from '../flow/indexed-modules'
import { isWithin } from '../flow/region-tree'
import { BlockEndings } from './block-endings'
import type { FrameOutcome } from './frame-outcome'
import type { FailureRetry, FailureUnknown } from './failure-contract'
import type { FrameStep } from './frame-steps'
import { isTimer, makesPromise } from './listed-steps'
import type { FailureCite } from './step-ledger'

const WAITS = /^(?:sleep|delay|wait|pause|backoff)/i

export type FoundRetry = Pick<FailureRetry, 'form' | 'repeats' | 'attempts' | 'delay'> & {
  conditions: AskedCondition[]
  cites: FailureCite[]
  /** Whether another round comes by a step of the frame. */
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

/** What a reader has to know when nothing shows where a number comes from. */
function unproven(
  reason: 'limit_source_unproven' | 'delay_source_unproven',
  found: { proven: boolean; cites: Limit['cites'] } | null
): FoundRetry['unknowns'] {
  return found && !found.proven ? [{ reason, cite: asCite(found.cites.at(-1)!) }] : []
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
    const wait = this.wait(node, [range])
    const cite: FailureCite = {
      module,
      range: guard === null ? range : guards[guard]!.range,
      role: 'condition'
    }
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
        ...(counted ? [] : unproven('limit_source_unproven', limit)),
        ...unproven('delay_source_unproven', wait)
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

  /** How long the code in some ranges pauses, or null when nothing in it looks like a pause. */
  private wait({ module }: FlowNode, ranges: readonly SourceRange[]): RetryPolicy['delay'] | null {
    const { calls } = module.facts
    const at = calls.findIndex((call, index) => {
      const target = module.target(module.links.calls[index]!.target)
      const name = target.to === 'symbol' ? target.symbol : call.target.members.at(-1)
      // A timer that only ends a slow request is no pause. One that settles a promise is.
      const settles =
        isTimer(module, { kind: 'call', at: index }) &&
        calls.some((one, made) => makesPromise(module, made) && encloses(one.range, call.range))
      return (
        ranges.some((range) => encloses(range, call.range)) && (settles || WAITS.test(name ?? ''))
      )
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
            ...unproven('limit_source_unproven', limit),
            ...unproven('delay_source_unproven', delay),
            ...(policy.byName ? [{ reason: 'dispatch_not_resolved' as const, cite }] : [])
          ]
        }
      ]
    })
  }

  /** A handler that makes the failed call again, or calls the function it is in. */
  private handlers(failed: Failed): FoundRetry[] {
    const { node, outcome } = failed
    const first = this.failedStep(failed)
    return failed.steps.flatMap((found): FoundRetry[] => {
      const { node: around, step, root, category, conditions } = found
      const runs = category === 'recovered' || category === 'affected'
      if (!first || step.kind !== 'call' || !runs) {
        return []
      }
      const recurses = this.leadsTo(around, step.at, node)
      if (!recurses && (step.key !== first.key || step.name !== first.name)) {
        return []
      }
      const handlers = outcome.recoveries.flatMap(({ kind, cites }) =>
        kind === 'catch' ? cites.filter(({ role }) => role === 'handler') : []
      )
      const wait = this.wait(
        root.node,
        handlers.map(({ range }) => range).filter((range) => encloses(range, root.step.range))
      )
      const limit = recurses ? this.policies.limitOf(conditions) : null
      const cite: FailureCite = { module: around.module, range: step.range, role: 'step' }
      return [
        {
          form: recurses ? 'recursion' : 'handler',
          repeats: step.name,
          attempts: recurses ? attemptsOf(limit) : { state: 'once' },
          delay: wait ? delayOf(wait) : { state: 'none_found' },
          conditions,
          cites: [cite, ...(limit?.cites ?? []).map(asCite), ...(wait?.cites ?? []).map(asCite)],
          again: () => recurses,
          unknowns: [
            ...unproven('limit_source_unproven', limit),
            ...unproven('delay_source_unproven', wait)
          ]
        }
      ]
    })
  }

  private leadsTo({ module }: FlowNode, at: number, goal: FlowNode): boolean {
    const target = module.target(module.links.calls[at]!.target)
    return (
      target.to === 'symbol' &&
      target.path === goal.module.path &&
      goal.symbol !== null &&
      goal.module.symbol(target.symbol) === goal.symbol
    )
  }
}
