import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import {
  catcherOf,
  isWithin,
  regionsAround,
  tryStatementOf,
  type TryStatement
} from '../flow/region-tree'
import { BlockEndings, type Endings } from './block-endings'
import type { FailureFrame, Recovery, StepReason } from './failure-contract'
import type { ListedStep } from './listed-steps'
import { isReturned, promiseUse } from './promise-use'
import {
  StepLedger,
  citedExits,
  type DecidedStep,
  type Decision,
  type FailureCite,
  type Reading
} from './step-ledger'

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

/** Follows one failure through the function whose call fails, up to where it is handled or leaves. */
export class FailedCall {
  private readonly module: IndexedModule
  private readonly ledger: StepLedger
  private readonly sequence: number
  private readonly region: number | null
  private readonly finalized = new Set<number>()
  private readonly recoveries: FoundRecovery[] = []
  private readonly unread: FailureCite[] = []
  /** Handlers in a promise chain that failed again. */
  private readonly passed: FailureCite[] = []
  private turn: LoopTurn | null = null

  constructor(
    private readonly node: FlowNode,
    private readonly at: number,
    private readonly delivery: Delivery,
    certain: boolean,
    private readonly reading: Reading
  ) {
    this.module = node.module
    const { sequence, region } = this.module.facts.calls[at]!
    this.sequence = sequence
    this.region = region
    this.ledger = new StepLedger(node, at, certain, reading)
  }

  follow(): FrameOutcome {
    this.ledger.earlier()
    switch (this.delivery) {
      case 'one_way':
        return this.unnoticed(false)
      case 'value':
        this.ledger.place(this.ledger.onward(this.sequence), {
          category: 'affected',
          reason: 'fallback_value',
          basis: [this.ledger.cite(this.at, 'failure')]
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
    const { calls, regions } = this.module.facts
    let at = this.at
    let mode = delivery
    for (;;) {
      const use = promiseUse(this.module, at)
      switch (use.way) {
        case 'awaited':
          return this.raise(at, 'awaited')
        case 'returned':
          // Only an error that is thrown at once reaches a `catch` around a `return` without `await`.
          if (mode === 'unknown' && catcherOf(regions, calls[at]!.region) !== null) {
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
            this.ledger.assumed.add('call_is_asynchronous')
          }
          this.ledger.alongside(by)
          if (join === 'allSettled') {
            this.recoveries.push({
              kind: 'settled_join',
              ends: new Map([['continues', null]]),
              cites: [this.ledger.cite(by, 'join')]
            })
            return this.goOn(by, [this.ledger.cite(by, 'join')])
          }
          if (join !== 'all') {
            this.ledger.doubt ??= 'join_can_settle_otherwise'
          }
          at = by
          break
        }
        case 'chained': {
          const { by, member } = use
          const handler = calls[by]!.onRejected
          if (member === 'finally') {
            this.ledger.callbacks(by, null, {
              category: 'independent',
              reason: 'runs_in_finally',
              basis: [this.ledger.cite(by, 'finally')]
            })
            at = by
            break
          }
          const taken = handler ? this.reading.values.declaration(this.module, handler) : null
          const logs = handler?.to === 'global' && handler.members[0] === 'console'
          this.ledger.callbacks(by, taken?.node ?? null, {
            category: 'stopped',
            reason: 'waits_for_failed_step',
            basis: [this.ledger.cite(this.at, 'failure'), this.ledger.cite(by, 'step')]
          })
          if (handler) {
            const cites = [this.ledger.cite(by, 'handler')]
            const read = taken?.members.length === 0 ? taken.node : null
            const ends = logs ? this.logged(cites) : this.rejected(read, cites)
            if (!ends.has('throws')) {
              return this.goOn(by, cites)
            }
            if (ends.size > 1) {
              this.ledger.doubt ??= 'handler_outcome_varies'
            }
            this.passed.push(...this.recoveries.at(-1)!.cites)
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
    let decision: Decision = {
      category: 'stopped',
      reason: 'waits_for_failed_step',
      basis: [this.ledger.cite(this.at, 'failure'), ...this.passed]
    }
    let varies = false
    for (;;) {
      const statement = this.climb(from)
      const tried = statement?.tried ?? null
      this.ledger.place(
        this.ledger.onward(sequence).filter(({ region }) => isWithin(regions, region, tried)),
        decision
      )
      if (!statement) {
        return this.escape(handling)
      }
      const handler = statement.handler!
      const cite: FailureCite = {
        module: this.module,
        range: regions[handler]!.range,
        role: 'handler'
      }
      const ends = this.ledger.endings.of(handler)
      this.ledger.handlers.add(handler)
      this.recoveries.push({ kind: 'catch', ends, cites: [cite, ...this.ledger.exits(ends)] })
      this.inHandler(handler, ends, cite)
      if (statement.finalizer !== null) {
        this.finalize(statement.finalizer)
      }
      const resume = this.ledger.lastOf(tried)
      if (!ends.has('throws')) {
        this.after(statement, resume, ends, cite)
        const value = this.givesValue(handler, resume)
        return this.outcome(
          handling,
          varies ? 'depends' : 'recovered',
          value ? { delivery: 'value', certain: false } : null
        )
      }
      if (ends.size > 1) {
        varies = true
        this.ledger.doubt ??= 'handler_outcome_varies'
        this.after(statement, resume, ends, cite)
      } else {
        decision = {
          category: 'unreachable',
          reason: 'handler_exits',
          basis: [...this.ledger.exits(ends), cite]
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
    const rest = (
      goesOn ? this.ledger.later(this.sequence) : this.ledger.onward(this.sequence)
    ).filter(({ region }) => !isWithin(regions, region, tried))
    const [only] = ends.size === 1 ? ends.keys() : []
    const loop = this.loopAround(regions[tried]!.region)
    if (loop !== null && TURNS.some((ending) => ends.has(ending))) {
      this.turn = { loop, from: handler }
    }
    const inLoop = (step: ListedStep) => loop !== null && isWithin(regions, step.region, loop)
    const basis = [...this.ledger.exits(ends), cite]
    for (const finalizer of this.climbing(handler)) {
      this.finalize(finalizer)
    }
    if (only === 'returns') {
      this.ledger.place(rest, { category: 'unreachable', reason: 'handler_exits', basis })
      return
    }
    const answer = [...regionsAround(regions, tried)].find((at) =>
      ['case', 'default'].includes(regions[at]!.kind)
    )
    const skipped = rest.filter(
      (step) =>
        !this.ledger.isBypassed(step.sequence) &&
        (only === 'next_turn' || only === 'leaves_loop'
          ? inLoop(step)
          : only === 'leaves_switch' &&
            answer !== undefined &&
            isWithin(regions, step.region, answer))
    )
    this.ledger.place(skipped, { category: 'unreachable', reason: 'handler_exits', basis })
    if (only === 'continues' || only === 'leaves_loop' || only === 'leaves_switch') {
      this.resumed(
        rest.filter((step) => only === 'leaves_loop' || loop === null || inLoop(step)),
        resume,
        [cite]
      )
    }
    this.ledger.place(rest, {
      category: 'affected',
      reason: ends.size > 1 ? 'handler_outcome_varies' : 'after_retries',
      basis: [...basis, ...this.asking(loop)]
    })
  }

  /** Steps that run because a fallback took the failure, as far as no other condition decides. */
  private resumed(steps: readonly ListedStep[], from: number, basis: FailureCite[]): void {
    const [certain, open] = this.ledger.byCondition(steps, from)
    this.ledger.assumed.add('handler_completes')
    this.ledger.place(certain, { category: 'recovered', reason: 'continues_after_fallback', basis })
    this.ledger.assumed.delete('handler_completes')
    this.ledger.place(open, { category: 'affected', reason: 'depends_on_branch', basis })
  }

  /** The rest of a function whose failed promise was turned into a value. */
  private goOn(taken: number, basis: FailureCite[]): FrameOutcome {
    const { regions, calls } = this.module.facts
    let by = taken
    let use = promiseUse(this.module, by)
    for (; use.way === 'chained'; use = promiseUse(this.module, by)) {
      by = use.by
      this.ledger.callbacks(
        by,
        null,
        use.member === 'finally'
          ? {
              category: 'independent',
              reason: 'runs_in_finally',
              basis: [this.ledger.cite(by, 'finally')]
            }
          : { category: 'recovered', reason: 'continues_after_fallback', basis }
      )
    }
    if (use.way === 'dropped') {
      return this.unnoticed(false)
    }
    const { sequence } = calls[by]!
    const loop = this.loopAround(this.region)
    const later = this.ledger.onward(sequence)
    if (loop !== null) {
      this.turn = { loop, from: this.region }
    }
    const [inside, outside] = [
      later.filter(({ region }) => loop === null || isWithin(regions, region, loop)),
      later.filter(({ region }) => loop !== null && !isWithin(regions, region, loop))
    ]
    this.resumed(inside, sequence, basis)
    this.ledger.place(outside, {
      category: 'affected',
      reason: 'after_retries',
      basis: [...basis, ...this.asking(loop)]
    })
    return this.outcome(
      'awaited',
      this.ledger.doubt ? 'depends' : 'recovered',
      isReturned(this.module.facts, by) ? { delivery: 'value', certain: false } : null
    )
  }

  /** The function answers with the failed promise, so no `catch` of its own sees the failure. */
  private leave(at: number): FrameOutcome {
    for (const finalizer of this.climbing(this.region)) {
      this.finalize(finalizer)
    }
    return this.yields
      ? this.lost('generator_consumer_unknown')
      : this.outcome('returned', this.ledger.doubt ? 'depends' : 'leaves', {
          delivery: at === this.at ? this.asyncOr('unknown') : 'async',
          certain: this.ledger.doubt === null
        })
  }

  private escape(handling: FrameOutcome['handling']): FrameOutcome {
    if (this.yields) {
      return this.lost('generator_consumer_unknown')
    }
    return this.outcome(
      handling,
      this.ledger.doubt ? 'depends' : 'leaves',
      this.node.symbol === null
        ? null
        : { delivery: this.asyncOr('sync'), certain: this.ledger.doubt === null }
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
    this.ledger.place(this.ledger.onward(this.sequence), {
      category: 'independent',
      reason: 'not_waited_for',
      basis: [this.ledger.cite(this.at, 'failure')]
    })
    return { ...this.outcome('not_waited_for', 'unnoticed', null), unhandled }
  }

  private lost(reason: StepReason): FrameOutcome {
    this.ledger.place(this.ledger.onward(this.sequence), {
      category: 'unknown',
      reason,
      basis: [this.ledger.cite(this.at, 'failure')]
    })
    return { ...this.outcome('unknown', 'unknown', null), reason }
  }

  private outcome(
    handling: FrameOutcome['handling'],
    result: FrameOutcome['result'],
    leaves: FrameOutcome['leaves']
  ): FrameOutcome {
    return {
      handling,
      result,
      ...(this.ledger.doubt && result !== 'recovered' ? { reason: this.ledger.doubt } : {}),
      ...this.ledger.close(),
      recoveries: this.recoveries,
      leaves,
      turn: this.turn,
      unhandled: false,
      unread: this.unread
    }
  }

  private inHandler(handler: number, ends: Endings, cite: FailureCite): void {
    const { regions } = this.module.facts
    const steps = this.ledger.usable().filter(({ region }) => isWithin(regions, region, handler))
    if (ends.has('throws')) {
      const only = ends.size === 1
      this.ledger.place(steps, {
        category: 'affected',
        reason: only ? 'handler_rethrows' : 'handler_outcome_varies',
        basis: [cite, ...this.ledger.exits(ends)]
      })
      return
    }
    const [certain, open] = this.ledger.byCondition(
      steps,
      this.ledger.lastOf(tryStatementOf(regions, handler)!.tried)
    )
    this.ledger.assumed.add('handler_completes')
    this.ledger.place(certain, { category: 'recovered', reason: 'fallback_runs', basis: [cite] })
    this.ledger.assumed.delete('handler_completes')
    this.ledger.place(open, { category: 'affected', reason: 'depends_on_branch', basis: [cite] })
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
    const ends = new BlockEndings(node.module.facts, symbol).of(null)
    const exits = citedExits(node.module, ends)
    this.recoveries.push({ kind: 'rejection_handler', ends, cites: [...cites, ...exits] })
    const throws = ends.has('throws')
    this.ledger.callback(node, {
      category: throws ? 'affected' : 'recovered',
      reason: !throws
        ? 'fallback_runs'
        : ends.size === 1
          ? 'handler_rethrows'
          : 'handler_outcome_varies',
      basis: [...cites, ...(throws ? exits : [])]
    })
    return ends
  }

  /** A handler that only writes to the console can't fail. */
  private logged(cites: FailureCite[]): Endings {
    const ends: Endings = new Map([['continues', null]])
    this.recoveries.push({ kind: 'rejection_handler', ends, cites })
    return ends
  }

  private finalize(region: number): void {
    const { regions } = this.module.facts
    const range = regions[region]!.range
    const basis: FailureCite[] = [{ module: this.module, range, role: 'finally' }]
    if (!this.finalized.has(region)) {
      this.finalized.add(region)
      const ends = this.ledger.endings.of(region)
      this.recoveries.push({ kind: 'finally', ends, cites: basis })
      if (!ends.has('continues') || ends.size > 1) {
        this.ledger.doubt ??= 'finally_can_end_it'
      }
    }
    const inside = this.ledger.usable().filter((step) => isWithin(regions, step.region, region))
    const [certain, open] = this.ledger.byCondition(inside, this.ledger.firstOf(region) - 1)
    this.ledger.place(certain, { category: 'independent', reason: 'runs_in_finally', basis })
    this.ledger.place(open, { category: 'affected', reason: 'depends_on_branch', basis })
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

  /** Whether the caller gets an answer that a handler gave, or the code after it. */
  private givesValue(handler: number, resume: number): boolean {
    const { regions, exits } = this.module.facts
    return exits.some(
      ({ kind, value, region, owner, sequence }) =>
        kind === 'return' &&
        owner === this.node.symbol &&
        value !== undefined &&
        (sequence > resume || isWithin(regions, region, handler))
    )
  }

  /** What decides whether a loop takes another turn. */
  private asking(loop: number | null): FailureCite[] {
    const { regions, guards } = this.module.facts
    const guard = loop === null ? null : regions[loop]!.guard
    return guard === null
      ? []
      : [{ module: this.module, range: guards[guard]!.range, role: 'condition' }]
  }

  private loopAround(region: number | null): number | null {
    const { regions } = this.module.facts
    return [...regionsAround(regions, region)].find((at) => regions[at]!.kind === 'loop') ?? null
  }
}
