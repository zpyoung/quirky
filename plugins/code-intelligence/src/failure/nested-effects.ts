import type { FunctionSteps, Step } from '../behavior/function-steps'
import type { AskedCondition } from '../behavior/retry-policy'
import { runningOwners } from '../flow/downstream-edges'
import { siteAt } from '../flow/flow-edge'
import { nodeKey, type FlowNode } from '../flow/indexed-modules'
import type { CallEdge, CallSite, FlowReach } from './flow-reach'
import { hasEffect, isListed, runsCallbacks, type ListedStep } from './listed-steps'

const MAX_DEPTH = 3
const MAX_FUNCTIONS = 40

export type NestedEffect = {
  node: FlowNode
  step: ListedStep
  /** The functions that lead to it, the outermost first. */
  through: string[]
  /** What has to hold in those functions for it to run. */
  conditions: AskedCondition[]
  /** Whether an earlier exit or a condition can keep it from running. */
  open: boolean
}

/** Whether a call surely runs what an edge names. */
function runs({ kind, status, via, next, call }: CallEdge): boolean {
  return (
    next !== null &&
    status === 'resolved' &&
    !next.module.test &&
    (kind === 'call' ||
      (kind === 'may_dispatch' && via !== undefined) ||
      (kind === 'callback' && via === undefined && runsCallbacks(call.module, call.at)))
  )
}

/** The effects a call has through the functions it runs, in the order they are written. */
export class NestedEffects {
  /** Functions that were left out of an answer because there were too many. */
  skipped = 0
  private readonly known = new Map<string, NestedEffect[]>()

  constructor(
    private readonly reach: FlowReach,
    private readonly steps: FunctionSteps
  ) {}

  of(call: CallSite): NestedEffect[] {
    const key = `${call.module.path} ${call.at}`
    const around = { through: [], conditions: [], open: false }
    const found = this.known.get(key) ?? this.below(call, around, new Set())
    this.known.set(key, found)
    return found
  }

  private below(
    call: CallSite,
    around: Pick<NestedEffect, 'through' | 'conditions' | 'open'>,
    seen: Set<string>
  ): NestedEffect[] {
    return this.reach
      .edgesOf(call)
      .filter(runs)
      .flatMap((edge) => {
        const node = edge.next!
        const key = nodeKey(node)
        if (seen.has(key)) {
          return []
        }
        if (around.through.length >= MAX_DEPTH || seen.size >= MAX_FUNCTIONS) {
          this.skipped += 1
          return []
        }
        seen.add(key)
        const through = [...around.through, siteAt(node).symbol ?? node.module.path]
        return [...runningOwners(node)].flatMap((symbol) =>
          this.inside({ module: node.module, symbol }, { ...around, through }, seen)
        )
      })
  }

  private inside(
    node: FlowNode,
    { through, conditions, open }: Pick<NestedEffect, 'through' | 'conditions' | 'open'>,
    seen: Set<string>
  ): NestedEffect[] {
    const { module } = node
    let left = false
    return this.steps.of(node).flatMap((step: Step): NestedEffect[] => {
      const own = step.conditions.map((condition) => ({ module, condition }))
      const around = {
        through,
        conditions: [...conditions, ...own],
        open: open || left || own.length > 0
      }
      left ||= step.kind === 'return' || step.kind === 'throw'
      if (!isListed(module, step)) {
        return []
      }
      const call = { module, at: step.at }
      const carries = step.kind === 'call' && runsCallbacks(module, step.at)
      return [
        ...(hasEffect(module, step) && !carries ? [{ node, step, ...around }] : []),
        ...(step.kind === 'call' ? this.below(call, around, seen) : [])
      ]
    })
  }
}
