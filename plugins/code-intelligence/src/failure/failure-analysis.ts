import { digestOf } from '../content-digest'
import type { AskedCondition, RetryPolicies } from '../behavior/retry-policy'
import type { FlowBudget } from '../flow/flow-budget'
import { siteAt } from '../flow/flow-edge'
import type { FlowNode } from '../flow/indexed-modules'
import { arrivalAt, type Arrival } from './failure-arrival'
import type { FailureFrame, FailureRisk, FailureUnknown, FaultKind } from './failure-contract'
import { FailedCall } from './failed-call'
import type { FrameOutcome } from './frame-outcome'
import type { CallEdge, CallSite, FlowReach } from './flow-reach'
import { annotated, frameSteps, ownEffects, type FrameStep } from './frame-steps'
import type { ListedStep } from './listed-steps'
import { NestedEffects } from './nested-effects'
import { RepeatedAttempts, type FoundRetry } from './repeated-attempts'
import type { FailureCite, Reading } from './step-ledger'

/** Functions one failure is followed through. */
const MAX_FRAMES = 60

/** One place where the step fails. */
export type FailureSite = Arrival & {
  call: CallSite
  status: FailureFrame['status']
  via?: FailureFrame['via']
  scope: FailureFrame['scope']
}

export type FoundFrame = Omit<FailureSite, 'delivery' | 'certain' | 'unhandled'> & {
  id: string
  flow: string
  parent: string | null
  node: FlowNode
  name: string
  cite: FailureCite
  /** What has to hold for the call to run at all. */
  own: AskedCondition[]
  outcome: FrameOutcome
  steps: FrameStep[]
  retries: (FoundRetry & { id: string })[]
  risks: (Pick<FailureRisk, 'kind' | 'evidence' | 'retry'> & { cites: FailureCite[] })[]
}

export type FoundUnknown = { reason: FailureUnknown['reason']; name?: string; cite?: FailureCite }

type Waiting = {
  site: FailureSite
  parent: string | null
  flow: string
  /** How many callers outside the flow lie between it and the flow. */
  outside: number
}

const UNREAD: ReadonlySet<string> = new Set([
  'promise_kept',
  'promise_handed_over',
  'sync_or_async_unknown',
  'callback_receiver_unknown',
  'generator_consumer_unknown'
] satisfies FoundUnknown['reason'][])

function isUnknown(reason: string | undefined): reason is FoundUnknown['reason'] {
  return reason !== undefined && UNREAD.has(reason)
}

/** Follows a failure from each place where the step fails, caller by caller. */
export class FailureAnalysis {
  readonly frames: FoundFrame[] = []
  readonly unknowns: FoundUnknown[] = []
  readonly effects: NestedEffects
  /** Callers that were found and left out. */
  unfollowed = 0
  private readonly attempts: RepeatedAttempts

  constructor(
    private readonly reach: FlowReach,
    private readonly reading: Reading,
    policies: RetryPolicies,
    private readonly budget: FlowBudget,
    private readonly question: { generationId: string; fault: FaultKind; depth: number }
  ) {
    this.effects = new NestedEffects(reach, reading.steps)
    this.attempts = new RepeatedAttempts(reading.steps, policies)
  }

  /** The ID of the flow a site starts. The same question about the same index gives the same one. */
  flowOf({ call: { module, at }, delivery }: FailureSite): string {
    const { generationId, fault } = this.question
    return digestOf([generationId, fault, module.path, module.facts.calls[at]!.range, delivery])
  }

  async follow(sites: readonly FailureSite[]): Promise<void> {
    const inside: Waiting[] = sites.map((site) => ({
      site,
      parent: null,
      flow: this.flowOf(site),
      outside: 0
    }))
    const outside: Waiting[] = []
    const seen = new Set<string>()
    const next = () => inside.shift() ?? outside.shift()
    for (let one = next(); one; one = next()) {
      const { site, flow } = one
      const { module, at } = site.call
      const key = [flow, module.path, at, site.delivery, site.certain].join(' ')
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      await this.budget.breathe()
      if (this.budget.spent || this.frames.length >= MAX_FRAMES) {
        if (!this.budget.spent) {
          this.budget.limits.add('nodes')
        }
        this.unfollowed += 1
        continue
      }
      const frame = this.frame(one)
      this.frames.push(frame)
      for (const caller of this.callers(frame, one)) {
        ;(caller.site.scope === 'flow' ? inside : outside).push(caller)
      }
    }
    const rerun = this.rerun()
    for (const frame of this.frames) {
      const { id, retries } = frame
      frame.steps = annotated(
        frame.steps,
        frame,
        (step) => rerun.has(id) || retries.some((retry) => retry.again(step))
      )
    }
  }

  /** The frames a failure came through before one that retries, which calls their functions again. */
  private rerun(): ReadonlySet<string> {
    const parents = new Map(this.frames.map(({ id, parent }) => [id, parent]))
    const found = new Set<string>()
    for (const { retries, parent } of this.frames) {
      let at = retries.length > 0 ? parent : null
      while (at !== null && !found.has(at)) {
        found.add(at)
        at = parents.get(at) ?? null
      }
    }
    return found
  }

  private frame({ site, parent, flow }: Waiting): FoundFrame {
    const { call, delivery, certain, unhandled, status, via, scope } = site
    const { module, at } = call
    const { owner, range, sequence } = module.facts.calls[at]!
    const node = { module, symbol: owner }
    const id = digestOf([flow, parent, module.path, range, delivery, certain])
    const outcome = new FailedCall(node, at, delivery, certain, this.reading).follow()
    const step = this.reading.steps
      .of(node)
      .find((found): found is ListedStep => found.kind === 'call' && found.at === at)
    const name = step?.name ?? ''
    const cite: FailureCite = { module, range, role: 'failure' }
    const found = frameSteps(outcome.steps, this.effects)
    const retries = this.attempts.of({ node, at, outcome, steps: found }).map((retry) => ({
      ...retry,
      id: digestOf([id, retry.form, ...retry.cites.map((one) => [one.module.path, one.range])])
    }))
    const inside = parent === null && step ? ownEffects({ node, step, cite }, this.effects) : []
    const last = found.findLastIndex(({ root }) => root.step.sequence < sequence)
    const steps = [...found.slice(0, last + 1), ...inside, ...found.slice(last + 1)]
    this.unknowns.push(
      ...(isUnknown(outcome.reason) ? [{ reason: outcome.reason, name, cite }] : []),
      ...(module.facts.state === 'indexed' ? [] : [{ reason: 'syntax_errors' as const, cite }]),
      ...outcome.unread.map((one) => ({ reason: 'fallback_not_read' as const, name, cite: one })),
      ...retries.flatMap((retry) =>
        retry.unknowns.map(({ reason, cite: where }) => ({
          reason,
          name: retry.repeats,
          cite: where
        }))
      )
    )
    // Nothing imports the failure of code that runs when a module loads.
    const lost = unhandled || outcome.unhandled || (owner === null && outcome.result === 'leaves')
    return {
      id,
      flow,
      parent,
      call,
      status,
      via,
      scope,
      node,
      name,
      cite,
      own: (step?.conditions ?? []).map((condition) => ({ module, condition })),
      outcome,
      steps,
      retries,
      risks: [
        ...this.repeats(retries, flow, module.facts.calls[at]!.repeatKey),
        ...(lost ? [{ kind: 'missing_handler' as const, cites: [cite] }] : [])
      ]
    }
  }

  private repeats(
    retries: FoundFrame['retries'],
    flow: string,
    ownKey: string | undefined
  ): FoundFrame['risks'] {
    const first = this.frames.find((frame) => frame.flow === flow)
    const key = first ? first.call.module.facts.calls[first.call.at]!.repeatKey : ownKey
    return retries.flatMap(({ id: retry, attempts: { state }, cites }) => [
      ...(this.question.fault !== 'rejection' && state !== 'one_per_member'
        ? [
            {
              kind: 'duplicate_dispatch' as const,
              retry,
              evidence: key === undefined ? ('none_found' as const) : ('key_passed' as const),
              cites
            }
          ]
        : []),
      ...(state === 'no_cap_found' ? [{ kind: 'no_retry_cap_found' as const, retry, cites }] : [])
    ])
  }

  private *callers(
    { id, node, outcome, scope }: FoundFrame,
    { flow, outside }: Waiting
  ): Generator<Waiting> {
    const { leaves } = outcome
    if (!leaves) {
      return
    }
    const arriving = function* (
      edges: readonly CallEdge[],
      where: FailureFrame['scope']
    ): Generator<Waiting> {
      for (const edge of edges) {
        const arrival = arrivalAt(edge, leaves)
        if (arrival) {
          const { call, status, via } = edge
          yield {
            site: { ...arrival, call, status, via, scope: where },
            parent: id,
            flow,
            outside: where === 'flow' ? 0 : outside + 1
          }
        }
      }
    }
    const near = scope === 'flow' ? this.reach.callers(node) : []
    yield* arriving(near, 'flow')
    // What a fallback gives instead matters to the flow, not to everyone who starts it.
    const goesOut = scope === 'callers' || this.reach.isEntry(node)
    if (!goesOut || leaves.delivery === 'value') {
      return
    }
    if (outside >= this.question.depth) {
      this.budget.limits.add('depth')
      this.unfollowed += 1
      return
    }
    const far = this.reach.outerCallers(node)
    if (near.length + far.length === 0) {
      const { path, symbol } = siteAt(node)
      const range = node.module.facts.symbols[node.symbol!]!.range
      this.unknowns.push({
        reason: 'callers_not_found',
        name: symbol ?? path,
        cite: { module: node.module, range, role: 'declaration' }
      })
    }
    yield* arriving(far, 'callers')
  }
}
