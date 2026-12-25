import type { FunctionSteps, Step, StepCondition } from '../behavior/function-steps'
import type { NamedValues } from '../behavior/named-values'
import { encloses } from '../behavior/source-ranges'
import type { SourceRange } from '../extraction/module-facts'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import {
  excludeEachOther,
  isWithin,
  regionsAround,
  tryStatementOf,
  type TryStatement
} from '../flow/region-tree'
import { BlockEndings, type Ending, type Endings } from './block-endings'
import type {
  AffectedStep,
  Category,
  FailureCitation,
  FailureFrame,
  Recovery,
  StepReason
} from './failure-contract'
import { cancels, isListed, isTimer, type ListedStep } from './listed-steps'
import { isReturned, promiseUse } from './promise-use'

/** How a failure arrives at a call: as an error, as a rejected promise, or not at all. */
export type Delivery =
  | 'sync'
  | 'async'
  | 'unknown'
  /** The call only sends, so its sender never hears of it. */
  | 'one_way'
  /** The function handled the failure and gives something else than usual. */
  | 'value'
  /** Nothing says how the receiver of a callback runs it. */
  | 'callback'

export type FailureCite = {
  module: IndexedModule
  range: SourceRange
  role: FailureCitation['role']
}

/** What decides a step, before it is written into the answer. */
export type Decision = {
  category: Category
  reason: StepReason
  basis: FailureCite[]
  assumptions: AffectedStep['assumptions']
}
export type DecidedStep = Decision & {
  node: FlowNode
  step: ListedStep
  /** Conditions the failed step doesn't share. */
  conditions: StepCondition[]
}

export type FoundRecovery = { kind: Recovery['kind']; ends: Endings; cites: FailureCite[] }

/** Where control goes on after the failure, when it can come back to the failed step in a loop. */
export type LoopTurn = {
  loop: number
  /** The block that runs before the next turn. */
  from: number | null
}

export type FrameOutcome = {
  handling: FailureFrame['handling']
  result: FailureFrame['result']
  reason?: StepReason
  steps: DecidedStep[]
  recoveries: FoundRecovery[]
  /** How the caller of the function hears of it. Null when it doesn't. */
  leaves: { delivery: Exclude<Delivery, 'one_way' | 'callback'>; certain: boolean } | null
  turn: LoopTurn | null
  /** Set when a rejected promise reaches no handler. */
  unhandled: boolean
  /** Fallbacks nobody could read, such as a parameter. */
  unread: FailureCite[]
  otherBranches: number
}

/** Endings of a block in a loop that lead to its next turn. */
const TURNS = ['continues', 'next_turn', 'leaves_switch'] as const
const DEFINITE: ReadonlySet<Category> = new Set(['stopped', 'unreachable', 'recovered'])

type Reading = { steps: FunctionSteps; values: NamedValues }

/** Follows one failure through the function whose call fails, up to where it is handled or leaves. */
export class FailedCall {
  private readonly module: IndexedModule
  private readonly all: Step[]
  private readonly sequence: number
  private readonly region: number | null
  private readonly own: ReadonlySet<string>
  private readonly endings: BlockEndings
  private readonly decided = new Map<Step, DecidedStep>()
  private readonly inCallbacks: DecidedStep[] = []
  private readonly handlers = new Set<number>()
  private readonly finalized = new Set<number>()
  private readonly recoveries: FoundRecovery[] = []
  private readonly unread: FailureCite[] = []
  private readonly assumed = new Set<AffectedStep['assumptions'][number]>()
  private doubt: StepReason | null
  private turn: LoopTurn | null = null

  constructor(
    private readonly node: FlowNode,
    private readonly at: number,
    private readonly delivery: Delivery,
    certain: boolean,
    private readonly reading: Reading
  ) {
    this.module = node.module
    const call = this.module.facts.calls[at]!
    this.sequence = call.sequence
    this.region = call.region
    this.doubt = certain ? null : 'dispatch_not_proven'
    this.all = reading.steps.of(node)
    this.endings = new BlockEndings(this.module.facts, node.symbol)
    const failed = this.all.find((step) => step.kind === 'call' && step.at === at)
    this.own = new Set((failed?.conditions ?? []).map(({ key, holds }) => `${key} ${holds}`))
  }

  follow(): FrameOutcome {
    this.earlier()
    switch (this.delivery) {
      case 'one_way':
        return this.unnoticed(false)
      case 'value':
        this.place(this.onward(this.sequence), {
          category: 'affected',
          reason: 'fallback_value',
          basis: [this.cite(this.at, 'failure')]
        })
        return this.outcome('fallback_value', 'recovered', null)
      case 'callback':
        return this.lost('callback_receiver_unknown')
      case 'sync':
        return this.raise(this.at, 'thrown')
      case 'async':
      case 'unknown':
        return this.settle(this.delivery)
    }
  }

  /** Follows a rejected promise through its chain and joins to whatever waits for it. */
  private settle(delivery: 'async' | 'unknown'): FrameOutcome {
    const { calls } = this.module.facts
    let at = this.at
    let mode = delivery
    for (;;) {
      const use = promiseUse(this.module, at)
      switch (use.way) {
        case 'awaited':
          return this.raise(at, 'awaited')
        case 'returned':
          // Only an error that is thrown at once reaches a `catch` around a `return` without `await`.
          if (mode === 'unknown' && this.isCaught(calls[at]!.region)) {
            return this.lost('sync_or_async_unknown')
          }
          return this.leave(at)
        case 'dropped':
          return mode === 'async' ? this.unnoticed(true) : this.lost('sync_or_async_unknown')
        case 'kept':
          return this.lost('promise_kept')
        case 'handed_over':
          return this.lost('promise_handed_over')
        case 'joined': {
          const { by, join } = use
          if (mode === 'unknown') {
            this.assumed.add('call_is_asynchronous')
          }
          this.alongside(by)
          if (join === 'allSettled') {
            this.recoveries.push({
              kind: 'settled_join',
              ends: new Map([['continues', null]]),
              cites: [this.cite(by, 'join')]
            })
            return this.goOn(by, [this.cite(by, 'join')])
          }
          if (join !== 'all') {
            this.doubt ??= 'join_can_settle_otherwise'
          }
          at = by
          break
        }
        case 'chained': {
          const { by, member } = use
          const handler = calls[by]!.onRejected
          if (member === 'finally') {
            this.callbacks(by, null, {
              category: 'independent',
              reason: 'runs_in_finally',
              basis: [this.cite(by, 'finally')]
            })
            at = by
            break
          }
          const taken = handler ? this.reading.values.declaration(this.module, handler) : null
          const logs = handler?.to === 'global' && handler.members[0] === 'console'
          this.callbacks(by, taken?.node ?? null, {
            category: 'stopped',
            reason: 'waits_for_failed_step',
            basis: [this.cite(this.at, 'failure'), this.cite(by, 'step')]
          })
          if (handler) {
            const cites = [this.cite(by, 'handler')]
            const read = taken?.members.length === 0 ? taken.node : null
            const ends = logs ? this.logged(cites) : this.rejected(read, cites)
            if (!ends.has('throws')) {
              return this.goOn(by, cites)
            }
            if (ends.size > 1) {
              this.doubt ??= 'handler_outcome_varies'
            }
          }
          at = by
          break
        }
      }
      mode = 'async'
    }
  }

  /** Follows an error from a call to the `catch` that takes it, and on when that one throws too. */
  private raise(at: number, handling: FrameOutcome['handling']): FrameOutcome {
    const { regions } = this.module.facts
    const sequence = this.module.facts.calls[at]!.sequence
    let from = this.region
    let decision: Omit<Decision, 'assumptions'> = {
      category: 'stopped',
      reason: 'waits_for_failed_step',
      basis: [this.cite(this.at, 'failure')]
    }
    let varies = false
    for (;;) {
      const statement = this.climb(from)
      const tried = statement?.tried ?? null
      this.place(
        this.onward(sequence).filter(({ region }) => isWithin(regions, region, tried)),
        decision
      )
      if (!statement) {
        return this.escape(handling, varies)
      }
      const handler = statement.handler!
      const cite: FailureCite = {
        module: this.module,
        range: regions[handler]!.range,
        role: 'handler'
      }
      const ends = this.endings.of(handler)
      this.handlers.add(handler)
      this.recoveries.push({ kind: 'catch', ends, cites: [cite, ...this.exits(ends)] })
      this.inHandler(handler, ends, cite)
      if (statement.finalizer !== null) {
        this.finalize(statement.finalizer)
      }
      const resume = this.lastOf(tried)
      if (!ends.has('throws')) {
        this.after(statement, resume, ends, cite)
        const value = ends.has('returns') && this.givesValue(handler)
        return this.outcome(
          handling,
          varies ? 'depends' : 'recovered',
          value ? { delivery: 'value', certain: false } : null
        )
      }
      if (ends.size > 1) {
        varies = true
        this.doubt ??= 'handler_outcome_varies'
        this.after(statement, resume, ends, cite)
      } else {
        decision = {
          category: 'unreachable',
          reason: 'handler_exits',
          basis: [...this.exits(ends), cite]
        }
      }
      from = handler
    }
  }

  /** What happens to the steps after a `try` once its handler took the failure. */
  private after(
    { tried, handler }: TryStatement,
    resume: number,
    ends: Endings,
    cite: FailureCite
  ): void {
    const { regions } = this.module.facts
    const goesOn = [...ends.keys()].some((ending) => ending !== 'returns' && ending !== 'throws')
    // A handler that goes on can reach what a `return` in the `try` keeps out of reach otherwise.
    const rest = (goesOn ? this.later(this.sequence) : this.onward(this.sequence)).filter(
      ({ region }) => !isWithin(regions, region, tried)
    )
    const [only] = ends.size === 1 ? ends.keys() : []
    const loop = this.loopAround(regions[tried]!.region)
    if (loop !== null && TURNS.some((ending) => ends.has(ending))) {
      this.turn = { loop, from: handler }
    }
    const inLoop = (step: Step) => loop !== null && isWithin(regions, step.region, loop)
    const basis = [...this.exits(ends), cite]
    if (only === 'returns') {
      for (const step of this.climbing(handler)) {
        this.finalize(step)
      }
      this.place(rest, { category: 'unreachable', reason: 'handler_exits', basis })
      return
    }
    const answer = [...regionsAround(regions, tried)].find((at) =>
      ['case', 'default'].includes(regions[at]!.kind)
    )
    const skipped = rest.filter(
      (step) =>
        !this.isBypassed(step.sequence) &&
        (only === 'next_turn' || only === 'leaves_loop'
          ? inLoop(step)
          : only === 'leaves_switch' &&
            answer !== undefined &&
            isWithin(regions, step.region, answer))
    )
    this.place(skipped, { category: 'unreachable', reason: 'handler_exits', basis })
    if (only === 'continues' || only === 'leaves_loop' || only === 'leaves_switch') {
      this.resumed(
        rest.filter((step) => only === 'leaves_loop' || loop === null || inLoop(step)),
        resume,
        [cite]
      )
    }
    this.place(rest, {
      category: 'affected',
      reason: ends.size > 1 ? 'handler_outcome_varies' : 'after_retries',
      basis
    })
  }

  /** Steps that run because a fallback took the failure, as far as no other condition decides. */
  private resumed(steps: readonly ListedStep[], from: number, basis: FailureCite[]): void {
    const [certain, open] = this.byCondition(steps, from)
    this.assumed.add('handler_completes')
    this.place(certain, { category: 'recovered', reason: 'continues_after_fallback', basis })
    this.place(open, { category: 'affected', reason: 'depends_on_branch', basis })
    this.assumed.delete('handler_completes')
  }

  /** The rest of a function whose failed promise was turned into a value. */
  private goOn(taken: number, basis: FailureCite[]): FrameOutcome {
    const { regions, calls } = this.module.facts
    let by = taken
    let use = promiseUse(this.module, by)
    for (; use.way === 'chained'; use = promiseUse(this.module, by)) {
      by = use.by
      this.callbacks(by, null, {
        category: use.member === 'finally' ? 'independent' : 'recovered',
        reason: use.member === 'finally' ? 'runs_in_finally' : 'continues_after_fallback',
        basis
      })
    }
    if (use.way === 'dropped') {
      return this.unnoticed(false)
    }
    const { sequence } = calls[by]!
    const loop = this.loopAround(this.region)
    const later = this.onward(sequence)
    if (loop !== null) {
      this.turn = { loop, from: this.region }
    }
    const [inside, outside] = [
      later.filter(({ region }) => loop === null || isWithin(regions, region, loop)),
      later.filter(({ region }) => loop !== null && !isWithin(regions, region, loop))
    ]
    this.resumed(inside, sequence, basis)
    this.place(outside, { category: 'affected', reason: 'after_retries', basis })
    return this.outcome(
      'awaited',
      this.doubt ? 'depends' : 'recovered',
      isReturned(this.module.facts, by) ? { delivery: 'value', certain: false } : null
    )
  }

  /** The function answers with the failed promise, so no `catch` of its own sees the failure. */
  private leave(at: number): FrameOutcome {
    for (const step of this.climbing(this.region)) {
      this.finalize(step)
    }
    return this.yields
      ? this.lost('generator_consumer_unknown')
      : this.outcome('returned', this.doubt ? 'depends' : 'leaves', {
          delivery: at === this.at ? this.asyncOr('unknown') : 'async',
          certain: this.doubt === null
        })
  }

  private escape(handling: FrameOutcome['handling'], varies: boolean): FrameOutcome {
    if (this.yields) {
      return this.lost('generator_consumer_unknown')
    }
    return this.outcome(
      handling,
      varies ? 'depends' : 'leaves',
      this.node.symbol === null
        ? null
        : { delivery: this.asyncOr('sync'), certain: this.doubt === null }
    )
  }

  private asyncOr(otherwise: 'sync' | 'unknown'): 'sync' | 'async' | 'unknown' {
    const { symbol } = this.node
    const isAsync = symbol !== null && this.module.facts.symbols[symbol]!.async === true
    return isAsync || (otherwise === 'unknown' && this.delivery === 'async') ? 'async' : otherwise
  }

  private get yields(): boolean {
    return this.module.facts.effects.some(
      ({ kind, owner }) => kind === 'yield' && owner === this.node.symbol
    )
  }

  /** Nothing in the function waits for the call, so everything goes on as before. */
  private unnoticed(unhandled: boolean): FrameOutcome {
    this.place(this.onward(this.sequence), {
      category: 'independent',
      reason: 'not_waited_for',
      basis: [this.cite(this.at, 'failure')]
    })
    return { ...this.outcome('not_waited_for', 'unnoticed', null), unhandled }
  }

  private lost(reason: StepReason): FrameOutcome {
    this.place(this.onward(this.sequence), {
      category: 'unknown',
      reason,
      basis: [this.cite(this.at, 'failure')]
    })
    return { ...this.outcome('unknown', 'unknown', null), reason }
  }

  private outcome(
    handling: FrameOutcome['handling'],
    result: FrameOutcome['result'],
    leaves: FrameOutcome['leaves']
  ): FrameOutcome {
    this.cancelled()
    const steps = [...this.decided.values(), ...this.inCallbacks]
    const listed = this.all.filter((step) => isListed(this.module, step))
    return {
      handling,
      result,
      ...(this.doubt && result !== 'recovered' ? { reason: this.doubt } : {}),
      steps: steps.sort((a, b) => a.step.sequence - b.step.sequence),
      recoveries: this.recoveries,
      leaves,
      turn: this.turn,
      unhandled: false,
      unread: this.unread,
      otherBranches: listed.filter(
        (step) => !this.decided.has(step) && (step.kind !== 'call' || step.at !== this.at)
      ).length
    }
  }

  /** Steps written before the failed one, which it can't change any more. */
  private earlier(): void {
    const { calls } = this.module.facts
    const before = this.all.filter(({ sequence }) => sequence < this.sequence)
    const running = (step: Step) => step.kind === 'call' && calls[step.at]!.dropped === true
    const basis = [this.cite(this.at, 'failure')]
    const listed = this.usable(before)
    this.assumed.add('not_cancelled_elsewhere')
    this.place(listed.filter(running), {
      category: 'independent',
      reason: 'not_waited_for',
      basis
    })
    this.assumed.delete('not_cancelled_elsewhere')
    this.place(listed, { category: 'independent', reason: 'precedes_failure', basis })
  }

  /** Calls whose promises are joined with the failed one. They already run when it fails. */
  private alongside(by: number): void {
    const { range } = this.module.facts.calls[by]!
    const near = this.usable(this.all).filter(
      (step) =>
        step.kind === 'call' &&
        step.at !== this.at &&
        (this.decided.get(step)?.reason ?? 'precedes_failure') === 'precedes_failure' &&
        encloses(range, step.range)
    )
    for (const step of near) {
      this.decided.delete(step)
    }
    this.assumed.add('not_cancelled_elsewhere')
    this.place(near, {
      category: 'independent',
      reason: 'started_alongside',
      basis: [this.cite(this.at, 'failure'), this.cite(by, 'join')]
    })
    this.assumed.delete('not_cancelled_elsewhere')
  }

  /** Work that runs beside the failure can be stopped by a handler or a `finally`. */
  private cancelled(): void {
    const stops = [...this.decided.values()].flatMap(({ category, reason, step }) => {
      const what = cancels(this.module, step)
      const runs =
        category === 'recovered' || category === 'affected' || reason === 'runs_in_finally'
      const cite: FailureCite = { module: this.module, range: step.range, role: 'step' }
      return what && runs ? [{ what, cite }] : []
    })
    for (const decided of this.decided.values()) {
      const cites = stops.flatMap(({ what, cite }) =>
        what === 'work' || isTimer(this.module, decided.step) ? [cite] : []
      )
      if (decided.assumptions.includes('not_cancelled_elsewhere') && cites.length > 0) {
        decided.category = 'affected'
        decided.reason = 'may_be_cancelled'
        decided.basis = [...decided.basis, ...cites]
      }
    }
  }

  private inHandler(handler: number, ends: Endings, cite: FailureCite): void {
    const { regions } = this.module.facts
    const steps = this.usable(this.all).filter(({ region }) => isWithin(regions, region, handler))
    if (ends.has('throws')) {
      const only = ends.size === 1
      this.place(steps, {
        category: 'affected',
        reason: only ? 'handler_rethrows' : 'handler_outcome_varies',
        basis: [cite, ...this.exits(ends)]
      })
      return
    }
    const [certain, open] = this.byCondition(
      steps,
      this.lastOf(tryStatementOf(regions, handler)!.tried)
    )
    this.assumed.add('handler_completes')
    this.place(certain, { category: 'recovered', reason: 'fallback_runs', basis: [cite] })
    this.assumed.delete('handler_completes')
    this.place(open, { category: 'affected', reason: 'depends_on_branch', basis: [cite] })
  }

  /** Reads the function that takes a rejection, and says how it can end. */
  private rejected(node: FlowNode | null, cites: FailureCite[]): Endings {
    const { symbol } = node ?? {}
    if (!node || symbol == null || node.module.facts.symbols[symbol]!.code === undefined) {
      // A handler nobody can read may well throw again.
      this.unread.push(cites[0]!)
      const ends: Endings = new Map([
        ['continues', null],
        ['throws', null]
      ])
      this.recoveries.push({ kind: 'rejection_handler', ends, cites })
      return ends
    }
    const endings = new BlockEndings(node.module.facts, symbol)
    const ends = endings.of(null)
    this.recoveries.push({ kind: 'rejection_handler', ends, cites })
    const throws = ends.has('throws')
    this.callback(node, {
      category: throws ? 'affected' : 'recovered',
      reason: !throws
        ? 'fallback_runs'
        : ends.size === 1
          ? 'handler_rethrows'
          : 'handler_outcome_varies',
      basis: cites
    })
    return ends
  }

  /** A handler that only writes to the console can't fail. */
  private logged(cites: FailureCite[]): Endings {
    const ends: Endings = new Map([['continues', null]])
    this.recoveries.push({ kind: 'rejection_handler', ends, cites })
    return ends
  }

  /** The functions a call in a promise chain was given, without the one that takes a rejection. */
  private callbacks(
    at: number,
    taken: FlowNode | null,
    decision: Omit<Decision, 'assumptions'>
  ): void {
    for (const symbol of this.module.facts.calls[at]!.callbacks) {
      if (taken?.module !== this.module || taken.symbol !== symbol) {
        this.callback({ module: this.module, symbol }, decision)
      }
    }
  }

  private callback(node: FlowNode, found: Omit<Decision, 'assumptions'>): void {
    const { steps } = this.reading
    const { regions } = node.module.facts
    const { exits } = new BlockEndings(node.module.facts, node.symbol)
    for (const step of steps.of(node)) {
      const elsewhere = [...regionsAround(regions, step.region)].some(
        (at) => regions[at]!.kind === 'catch'
      )
      if (elsewhere || !isListed(node.module, step)) {
        continue
      }
      const open =
        step.conditions.length > 0 || exits.some(({ sequence }) => sequence < step.sequence)
      const decision = this.doubted(found)
      const depends = decision.category === 'recovered' && open
      this.inCallbacks.push({
        ...decision,
        ...(depends ? { category: 'affected', reason: 'depends_on_branch' } : {}),
        assumptions: decision.category === 'recovered' && !open ? ['handler_completes'] : [],
        node,
        step,
        conditions: step.conditions
      })
    }
  }

  private finalize(region: number): void {
    const { regions } = this.module.facts
    const range = regions[region]!.range
    const basis: FailureCite[] = [{ module: this.module, range, role: 'finally' }]
    if (!this.finalized.has(region)) {
      this.finalized.add(region)
      const ends = this.endings.of(region)
      this.recoveries.push({ kind: 'finally', ends, cites: basis })
      if (!ends.has('continues') || ends.size > 1) {
        this.doubt ??= 'finally_can_end_it'
      }
    }
    const inside = this.usable(this.all).filter((step) => isWithin(regions, step.region, region))
    const [certain, open] = this.byCondition(inside, this.firstOf(region) - 1)
    this.place(certain, { category: 'independent', reason: 'runs_in_finally', basis })
    this.place(open, { category: 'affected', reason: 'depends_on_branch', basis })
  }

  /** Runs every `finally` between a region and the `try` whose handler takes the failure. */
  private climb(from: number | null): TryStatement | null {
    const { regions } = this.module.facts
    for (const at of regionsAround(regions, from)) {
      const statement = tryStatementOf(regions, at)
      if (statement && regions[at]!.kind === 'try' && statement.handler !== null) {
        return statement
      }
      if (statement?.finalizer != null && regions[at]!.kind !== 'finally') {
        this.finalize(statement.finalizer)
      }
    }
    return null
  }

  /** Every `finally` that runs when the function is left from a region. */
  private climbing(from: number | null): number[] {
    const { regions } = this.module.facts
    return [...regionsAround(regions, from)].flatMap((at) => {
      const finalizer =
        regions[at]!.kind === 'finally' ? null : tryStatementOf(regions, at)?.finalizer
      return finalizer == null ? [] : [finalizer]
    })
  }

  private isCaught(region: number | null): boolean {
    const { regions } = this.module.facts
    return [...regionsAround(regions, region)].some(
      (at) => regions[at]!.kind === 'try' && tryStatementOf(regions, at)!.handler !== null
    )
  }

  private later(sequence: number): ListedStep[] {
    return this.usable(this.all).filter((step) => step.sequence > sequence)
  }

  /** Later steps the function gets to when nothing fails. */
  private onward(sequence: number): ListedStep[] {
    return this.later(sequence).filter((step) => !this.isBypassed(step.sequence))
  }

  /** Listed steps a turn that runs the failed step can also run. */
  private usable(steps: readonly Step[]): ListedStep[] {
    const { regions } = this.module.facts
    return steps.filter((step): step is ListedStep => {
      if ((step.kind === 'call' && step.at === this.at) || !isListed(this.module, step)) {
        return false
      }
      const otherHandler = [...regionsAround(regions, step.region)].some(
        (at) =>
          regions[at]!.kind === 'catch' &&
          !this.handlers.has(at) &&
          !isWithin(regions, this.region, at)
      )
      return !otherHandler && !excludeEachOther(regions, this.region, step.region)
    })
  }

  /** Splits steps into those that run whatever the values are, and those a condition decides. */
  private byCondition(steps: readonly ListedStep[], from: number): [ListedStep[], ListedStep[]] {
    const { regions } = this.module.facts
    const runs = (step: ListedStep) =>
      this.extra(step).length === 0 &&
      !this.endings.exits.some(
        ({ sequence, region }) =>
          sequence > from &&
          sequence < step.sequence &&
          !excludeEachOther(regions, region, step.region)
      )
    return [steps.filter(runs), steps.filter((step) => !runs(step))]
  }

  /** Conditions of a step that the failed step doesn't share. The handler it is in is none of them. */
  private extra({ conditions }: Step): StepCondition[] {
    return conditions.filter(
      ({ key, holds, kind }) => kind !== 'catch' && !this.own.has(`${key} ${holds}`)
    )
  }

  /** Whether the function always ends between the failed step and a later one, also without a failure. */
  private isBypassed(sequence: number): boolean {
    const { regions } = this.module.facts
    return this.endings.exits.some(
      (exit) =>
        (exit.ends === 'returns' || exit.ends === 'throws') &&
        exit.sequence > this.sequence &&
        exit.sequence < sequence &&
        isWithin(regions, this.region, exit.region)
    )
  }

  private givesValue(handler: number): boolean {
    const { regions, exits } = this.module.facts
    return exits.some(
      ({ kind, value, region }) =>
        kind === 'return' && value !== undefined && isWithin(regions, region, handler)
    )
  }

  private loopAround(region: number | null): number | null {
    const { regions } = this.module.facts
    return [...regionsAround(regions, region)].find((at) => regions[at]!.kind === 'loop') ?? null
  }

  private sequencesIn(region: number | null): number[] {
    const { regions, calls, effects, exits, jumps } = this.module.facts
    return [calls, effects, exits, jumps].flatMap((rows) =>
      rows.flatMap((row) =>
        row.owner === this.node.symbol && isWithin(regions, row.region, region)
          ? [row.sequence]
          : []
      )
    )
  }

  private lastOf(region: number | null): number {
    return Math.max(this.sequence, ...this.sequencesIn(region))
  }

  private firstOf(region: number): number {
    return Math.min(Infinity, ...this.sequencesIn(region))
  }

  private exits(ends: Endings): FailureCite[] {
    const cite = ([ending, range]: [Ending, SourceRange | null]): FailureCite[] =>
      range && ending !== 'continues' ? [{ module: this.module, range, role: 'exit' }] : []
    return [...ends].flatMap(cite)
  }

  private cite(at: number, role: FailureCite['role']): FailureCite {
    return { module: this.module, range: this.module.facts.calls[at]!.range, role }
  }

  private doubted(decision: Omit<Decision, 'assumptions'>): Omit<Decision, 'assumptions'> {
    if (this.module.facts.state !== 'indexed') {
      return { ...decision, category: 'unknown', reason: 'syntax_errors' }
    }
    return this.doubt && DEFINITE.has(decision.category)
      ? { ...decision, category: 'affected', reason: this.doubt }
      : decision
  }

  /** Decides steps nothing was said about yet. The first decision is the one nearest to the failure. */
  private place(steps: readonly ListedStep[], found: Omit<Decision, 'assumptions'>): void {
    const decision = this.doubted(found)
    for (const step of steps) {
      if (!this.decided.has(step)) {
        this.decided.set(step, {
          ...decision,
          assumptions: [...this.assumed],
          node: this.node,
          step,
          conditions: this.extra(step)
        })
      }
    }
  }
}
