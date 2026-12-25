import type { FunctionSteps, Step, StepCondition } from '../behavior/function-steps'
import type { NamedValues } from '../behavior/named-values'
import { encloses } from '../behavior/source-ranges'
import type { SourceRange } from '../extraction/module-facts'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import { catcherOf, excludeEachOther, isWithin, regionsAround } from '../flow/region-tree'
import { BlockEndings, type Endings } from './block-endings'
import type { CallNature } from './call-nature'
import type { AffectedStep, Category, FailureCitation, StepReason } from './failure-contract'
import { cancels, isListed, isTimer, type ListedStep } from './listed-steps'

export type FailureCite = {
  module: IndexedModule
  range: SourceRange
  role: FailureCitation['role']
}

/** What decides a step, before it is written into the answer. */
export type Decision = { category: Category; reason: StepReason; basis: FailureCite[] }
type Assumption = AffectedStep['assumptions'][number]

export type DecidedStep = Decision & {
  assumptions: Assumption[]
  node: FlowNode
  step: ListedStep
  /** Conditions the failed step doesn't share. */
  conditions: StepCondition[]
}

export type Reading = { steps: FunctionSteps; values: NamedValues; nature: CallNature }

const BRANCHES: ReadonlySet<string> = new Set(['true', 'false', 'case', 'default'])
const DEFINITE: ReadonlySet<Category> = new Set(['stopped', 'unreachable', 'recovered'])

/** The statements that end a block, for a reader to check. */
export function citedExits(module: IndexedModule, ends: Endings): FailureCite[] {
  return [...ends].flatMap(([ending, range]): FailureCite[] =>
    range && ending !== 'continues' ? [{ module, range, role: 'exit' }] : []
  )
}

/** The steps of one function around the call that fails, and what was decided about each. */
export class StepLedger {
  readonly module: IndexedModule
  readonly endings: BlockEndings
  /** Handlers that run because of the failure. */
  readonly handlers = new Set<number>()
  /** What new decisions rest on. */
  readonly assumed = new Set<Assumption>()
  /** Why nothing that depends on the failure is certain, once there is a reason. */
  doubt: StepReason | null
  private readonly all: Step[]
  private readonly sequence: number
  private readonly region: number | null
  private readonly own: ReadonlySet<string>
  private readonly decided = new Map<Step, DecidedStep>()
  private readonly inCallbacks: DecidedStep[] = []

  constructor(
    private readonly node: FlowNode,
    private readonly at: number,
    certain: boolean,
    private readonly reading: Reading
  ) {
    this.module = node.module
    const { sequence, region } = this.module.facts.calls[at]!
    this.sequence = sequence
    this.region = region
    this.doubt = certain ? null : 'dispatch_not_proven'
    this.all = reading.steps.of(node)
    this.endings = new BlockEndings(this.module.facts, node.symbol)
    const failed = this.all.find((step) => step.kind === 'call' && step.at === at)
    this.own = new Set((failed?.conditions ?? []).map(({ key, holds }) => `${key} ${holds}`))
  }

  /** Every decision, in the order of the source, and how many steps got none. */
  close(): { steps: DecidedStep[]; otherBranches: number } {
    this.cancelled()
    const steps = [...this.decided.values(), ...this.inCallbacks]
    return {
      steps: steps.sort((a, b) => a.step.sequence - b.step.sequence),
      otherBranches: this.all.filter(
        (step) =>
          isListed(this.module, step) &&
          !this.decided.has(step) &&
          (step.kind !== 'call' || step.at !== this.at)
      ).length
    }
  }

  /** Steps written before the failed one, which it can't change any more. */
  earlier(): void {
    const { calls } = this.module.facts
    const before = this.all.filter(({ sequence }) => sequence < this.sequence)
    const running = (step: Step) =>
      step.kind === 'call' &&
      calls[step.at]!.dropped === true &&
      (isTimer(this.module, step) || this.reading.nature.of(this.module, step.at) === 'async')
    const basis = [this.cite(this.at, 'failure')]
    const listed = this.usable(before)
    this.assumed.add('not_cancelled_elsewhere')
    for (const step of listed.filter(running)) {
      this.place([step], {
        category: 'independent',
        reason: 'not_waited_for',
        basis: [...basis, this.cite(step.at, 'step')]
      })
    }
    this.assumed.delete('not_cancelled_elsewhere')
    this.place(listed, { category: 'independent', reason: 'precedes_failure', basis })
  }

  /** Calls whose promises are joined with the failed one. They already run when it fails. */
  alongside(by: number): void {
    const { range } = this.module.facts.calls[by]!
    const near = this.usable().filter(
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

  /** The functions a call in a promise chain was given, without the one that takes a rejection. */
  callbacks(at: number, taken: FlowNode | null, decision: Decision): void {
    for (const symbol of this.module.facts.calls[at]!.callbacks) {
      if (taken?.module !== this.module || taken.symbol !== symbol) {
        this.callback({ module: this.module, symbol }, decision)
      }
    }
  }

  callback(node: FlowNode, found: Decision): void {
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

  later(sequence: number): ListedStep[] {
    return this.usable().filter((step) => step.sequence > sequence)
  }

  /** Later steps the function gets to when nothing fails. */
  onward(sequence: number): ListedStep[] {
    return this.later(sequence).filter((step) => !this.isBypassed(step.sequence))
  }

  /** Listed steps a turn that runs the failed step can also run. */
  usable(steps: readonly Step[] = this.all): ListedStep[] {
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
      return !otherHandler && !this.exclude(this.region, step.region) && !this.isLeftBehind(step)
    })
  }

  /** Whether no turn runs both of two regions. */
  private exclude(left: number | null, right: number | null): boolean {
    return (
      excludeEachOther(this.module.facts.regions, left, right) ||
      this.endings.areDifferentCases(left, right)
    )
  }

  /** Whether a step is in an earlier branch that leaves the function, so no turn runs both. */
  private isLeftBehind({ region, sequence }: Step): boolean {
    const { regions } = this.module.facts
    return [...regionsAround(regions, region)].some(
      (at) =>
        sequence < this.sequence &&
        BRANCHES.has(regions[at]!.kind) &&
        !isWithin(regions, this.region, at) &&
        [...this.endings.of(at).keys()].every(
          (ending) =>
            ending === 'returns' || (ending === 'throws' && catcherOf(regions, at) === null)
        )
    )
  }

  /** Splits steps into those that run whatever the values are, and those a condition decides. */
  byCondition(steps: readonly ListedStep[], from: number): [ListedStep[], ListedStep[]] {
    const runs = (step: ListedStep) =>
      this.extra(step).length === 0 &&
      !this.endings.exits.some(
        (exit) =>
          exit.sequence > from &&
          exit.sequence < step.sequence &&
          !this.exclude(exit.region, step.region) &&
          this.endings.skips(exit, step.region)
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
  isBypassed(sequence: number): boolean {
    const { regions } = this.module.facts
    return this.endings.exits.some(
      (exit) =>
        (exit.ends === 'returns' || exit.ends === 'throws') &&
        exit.sequence > this.sequence &&
        exit.sequence < sequence &&
        isWithin(regions, this.region, exit.region)
    )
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

  lastOf(region: number | null): number {
    return Math.max(this.sequence, ...this.sequencesIn(region))
  }

  firstOf(region: number): number {
    return Math.min(Infinity, ...this.sequencesIn(region))
  }

  exits(ends: Endings): FailureCite[] {
    return citedExits(this.module, ends)
  }

  cite(at: number, role: FailureCite['role']): FailureCite {
    return { module: this.module, range: this.module.facts.calls[at]!.range, role }
  }

  private doubted(decision: Decision): Decision {
    if (this.module.facts.state !== 'indexed') {
      return { ...decision, category: 'unknown', reason: 'syntax_errors' }
    }
    return this.doubt && DEFINITE.has(decision.category)
      ? { ...decision, category: 'affected', reason: this.doubt }
      : decision
  }

  /** Decides steps nothing was said about yet. The first decision is the one nearest to the failure. */
  place(steps: readonly ListedStep[], found: Decision): void {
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
