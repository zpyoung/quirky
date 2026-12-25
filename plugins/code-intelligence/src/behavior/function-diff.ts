import type { Condition, SourceRange } from '../extraction/module-facts'
import type { FlowNode } from '../flow/indexed-modules'
import type { ChangeKind, Inference, Outcome } from './behavior-contract'
import {
  basisUnknowns,
  declared,
  siteOfStep,
  unknownsOf,
  type Cited,
  type FoundChange,
  type FoundSide
} from './found-change'
import type { FunctionPair } from './function-matching'
import { overlap, reach } from './conditional-inference'
import { relocatedSteps } from './relocated-steps'
import {
  placed,
  placeOf,
  type FunctionSteps,
  type PlacedStep,
  type Step,
  type StepCondition,
  type Translate
} from './function-steps'
import type { HeldNumber, NamedValues } from './named-values'
import { encloses } from './source-ranges'
import { alignSteps } from './step-alignment'

export type SourceReader = { values: NamedValues; steps: FunctionSteps }

type StepPair = { before: PlacedStep; after: PlacedStep }
type Bound = { left: string; op: string; number: HeldNumber }
type Sides = 'before' | 'after'

const EXITS: ReadonlySet<string> = new Set(['return', 'throw'])
/** The steps in the same block that say where a moved one went. */
const MAX_ORDER = 12

function grouped<T>(rows: readonly T[], key: (row: T) => string): T[][] {
  return [...Map.groupBy(rows, key).values()]
}

function waits({ handling }: Step): boolean {
  return handling === 'awaited' || handling === 'joined'
}

/** Compares two versions of one function and says what each difference means for its steps. */
export class FunctionDiff {
  private readonly found: FoundChange[] = []

  constructor(
    private readonly pair: FunctionPair,
    private readonly readers: Record<Sides, SourceReader>,
    private readonly translate: Translate,
    /** Functions only one of the sources has, by path and name. */
    private readonly lone: Record<Sides, ReadonlyMap<string, FlowNode>>
  ) {}

  /** Null when the functions have too many steps to compare. */
  changes(): FoundChange[] | null {
    const { before, after } = this.pair
    const aligned = alignSteps(
      placed(this.readers.before.steps.of(before, this.translate)),
      placed(this.readers.after.steps.of(after))
    )
    if (!aligned) {
      return null
    }
    // An exit has no name of its own, so an equal one elsewhere is another exit.
    const isExit = ({ kind }: Step) => EXITS.has(kind)
    const moved = aligned.moved.filter(({ after: step }) => !isExit(step))
    const exits = aligned.moved.filter(({ after: step }) => isExit(step))
    const removed = new Set([...aligned.removed, ...exits.map((one) => one.before)])
    const added = new Set([...aligned.added, ...exits.map((one) => one.after)])
    const kept = [...aligned.kept, ...moved]

    this.protection(kept, removed, added)
    this.guards(kept, removed, added)
    const reordered = moved.filter(({ before: old, after: now }) => old.place === now.place)
    // A method called on the result before it goes where that call goes, so that call says enough.
    const heads = reordered.filter(({ after: step }) => !step.name.startsWith('*.'))
    this.order(heads.length > 0 ? heads : reordered)
    this.waiting(kept)
    this.exits(removed, added)
    this.found.push(...this.relocated(removed, added))
    this.targets(removed, added)
    this.steps('removed', removed)
    this.steps('added', added)
    return this.found
  }

  private side(side: Sides, steps: readonly Step[], cites: Cited[] = []): FoundSide {
    const { module, symbol } = this.pair[side]
    const [first] = steps
    return {
      node: { module, symbol },
      conditions: (first?.conditions ?? []).map((condition) => ({ module, condition })),
      cites: [...cites, ...steps.map(({ range }) => ({ module, range, role: 'step' as const }))]
    }
  }

  private add(
    kind: ChangeKind,
    sides: Pick<FoundChange, 'before' | 'after'>,
    rows: { outcomes: Outcome[]; steps: Partial<Record<Sides, readonly Step[]>> },
    inferred: Inference[] = []
  ): void {
    const { basis, before, after } = this.pair
    const { before: earlier = [], after: later = [] } = rows.steps
    this.found.push({
      kind,
      basis,
      ...sides,
      outcomes: rows.outcomes,
      outside: [...earlier, ...later].some((step) => step.outside),
      inferred,
      unknowns: [
        ...basisUnknowns(basis),
        // A step both sources have leaves the same open, so the later one says it for both.
        ...(later.length > 0
          ? unknownsOf('after', after.module, later)
          : unknownsOf('before', before.module, earlier))
      ]
    })
  }

  private outcome(change: Outcome['change'], pair: Partial<StepPair>): Outcome {
    const step = (pair.after ?? pair.before)!
    return {
      kind: step.kind,
      name: step.name,
      change,
      ...(pair.before ? { before: siteOfStep(this.pair.before.module, pair.before) } : {}),
      ...(pair.after ? { after: siteOfStep(this.pair.after.module, pair.after) } : {})
    }
  }

  private regionRange(side: Sides, region: number): SourceRange {
    return this.pair[side].module.facts.regions[region]!.range
  }

  /** Steps that a `catch` no longer covers, or that one covers now. */
  private protection(kept: StepPair[], removed: Set<PlacedStep>, added: Set<PlacedStep>): void {
    const lost = kept.filter(({ before, after }) => before.caughtBy !== null && !this.caught(after))
    const gained = kept.filter(
      ({ before, after }) => after.caughtBy !== null && !this.caught(before)
    )
    for (const [kind, side, pairs, rest] of [
      ['catch_removed', 'before', lost, removed],
      ['catch_added', 'after', gained, added]
    ] as const) {
      for (const group of grouped(pairs, (pair) => String(pair[side].caughtBy))) {
        const handler = group[0]![side].caughtBy!
        const inside = [...rest].filter(({ range }) =>
          encloses(this.regionRange(side, handler), range)
        )
        inside.forEach((step) => rest.delete(step))
        const { module } = this.pair[side]
        const cite: Cited = { module, range: this.regionRange(side, handler), role: 'handler' }
        this.add(
          kind,
          {
            before: this.side(
              'before',
              group.map((one) => one.before),
              side === 'before' ? [cite] : []
            ),
            after: this.side(
              'after',
              group.map((one) => one.after),
              side === 'after' ? [cite] : []
            )
          },
          {
            outcomes: [
              ...inside.map((step) =>
                this.outcome(kind === 'catch_removed' ? 'removed' : 'added', { [side]: step })
              ),
              ...group.map((pair) => this.outcome('conditional', pair))
            ],
            steps: { before: inside, after: group.map((one) => one.after) }
          },
          kind === 'catch_removed'
            ? [
                {
                  claim: 'later_failures_reach_callers',
                  basis: 'conditional',
                  assumptions: ['call_can_fail']
                }
              ]
            : []
        )
      }
    }
  }

  private caught({ caughtBy }: Step): boolean {
    return caughtBy !== null
  }

  /** Steps that depend on another condition than before, one change for each condition. */
  private guards(kept: StepPair[], removed: Set<PlacedStep>, added: Set<PlacedStep>): void {
    const differing = kept.flatMap((pair) => {
      const gone = missing(pair.before.conditions, pair.after.conditions)
      const come = missing(pair.after.conditions, pair.before.conditions)
      return gone.length + come.length > 0 ? [{ ...pair, gone, come }] : []
    })
    const signature = ({ gone, come }: (typeof differing)[number]) =>
      JSON.stringify([gone, come].map((list) => [...new Set(list.map(({ key }) => key))].sort()))
    for (const group of grouped(differing, signature)) {
      const { gone, come } = group[0]!
      const outcomes = group.map((pair) => this.outcome('conditional', pair))
      const exits: Outcome[] = []
      const exitCites: Record<Sides, Cited[]> = { before: [], after: [] }
      for (const [side, list, rest] of [
        ['before', gone, removed],
        ['after', come, added]
      ] as const) {
        // The early exit that makes the other steps depend on a condition belongs to the same change.
        for (const step of rest) {
          const caused = list.some(
            ({ key, holds, earlyExit }) =>
              earlyExit && step.conditions.some((one) => one.key === key && one.holds !== holds)
          )
          if (EXITS.has(step.kind) && caused) {
            rest.delete(step)
            exits.push(this.outcome(side === 'before' ? 'removed' : 'added', { [side]: step }))
            exitCites[side].push({
              module: this.pair[side].module,
              range: step.range,
              role: 'step'
            })
          }
        }
      }
      const cites = (side: Sides, list: readonly StepCondition[]): Cited[] => {
        const { module } = this.pair[side]
        const conditions = list.flatMap((condition) => [
          { module, range: condition.range, role: 'condition' as const },
          ...this.bounds(side, condition).map(({ number }) => ({
            module: number.node.module,
            range: number.node.module.facts.symbols[number.node.symbol!]!.range,
            role: 'value' as const
          }))
        ])
        return [...conditions, ...exitCites[side]]
      }
      const steps = { before: group.map((one) => one.before), after: group.map((one) => one.after) }
      const [kind, limits] = this.guardKind(gone, come)
      this.add(
        kind,
        {
          before: {
            ...this.side('before', steps.before, cites('before', gone)),
            ...limits?.before
          },
          after: { ...this.side('after', steps.after, cites('after', come)), ...limits?.after }
        },
        { outcomes: [...exits, ...outcomes], steps },
        kind === 'limit_changed' || kind === 'retry_limit_changed' ? [] : reach(kind, steps.after)
      )
    }
  }

  private guardKind(
    gone: readonly StepCondition[],
    come: readonly StepCondition[]
  ): [ChangeKind, Record<Sides, Pick<FoundSide, 'limit'>>?] {
    if (gone.length === 0) {
      return ['guard_added']
    }
    if (come.length === 0) {
      return ['guard_removed']
    }
    const keys = (list: readonly StepCondition[]) =>
      list
        .map(({ key }) => key)
        .sort()
        .join('\n')
    if (keys(gone) === keys(come)) {
      return ['guard_inverted']
    }
    const [before, ...more] = gone.flatMap((one) => this.bounds('before', one))
    const [after, ...others] = come.flatMap((one) => this.bounds('after', one))
    if (
      before &&
      after &&
      more.length + others.length === 0 &&
      before.left === after.left &&
      before.op === after.op &&
      before.number.value !== after.number.value
    ) {
      const limit = ({ number: { value, label } }: Bound) => ({ limit: { value, label } })
      return [
        this.repeats(gone) && this.repeats(come) ? 'retry_limit_changed' : 'limit_changed',
        { before: limit(before), after: limit(after) }
      ]
    }
    return ['guard_changed']
  }

  /** Whether a loop tries something again after a failure. */
  private repeats(conditions: readonly StepCondition[]): boolean {
    const { regions } = this.pair.before.module.facts
    const { regions: later } = this.pair.after.module.facts
    const tries = (list: typeof regions, guard: number | null) =>
      list.some(
        ({ kind, region }) =>
          kind === 'catch' &&
          list.some((one, at) => one.kind === 'loop' && one.guard === guard && at === region)
      )
    return conditions.some(
      ({ kind, guard }) => kind === 'loop' && (tries(regions, guard) || tries(later, guard))
    )
  }

  /** The numbers a condition compares something with. */
  private bounds(side: Sides, { guard }: StepCondition): Bound[] {
    const { module } = this.pair[side]
    const condition: Condition | null =
      guard === null ? null : module.facts.guards[guard]!.condition
    return (condition?.terms ?? []).flatMap(({ op, left, right }) => {
      const number = right?.is === 'number' ? null : this.readers[side].values.number(module, right)
      const value = right?.is === 'number' ? right.value : number?.value
      return value !== undefined && (left.is === 'name' || left.is === 'call')
        ? [{ left: left.label, op, number: number ?? { value, node: this.pair[side], label: '' } }]
        : []
    })
  }

  private order(moved: StepPair[]): void {
    for (const group of grouped(moved, ({ before }) => before.place)) {
      const place = group[0]!.before.place
      const names = (side: Sides) =>
        this.readers[side].steps
          .of(this.pair[side], side === 'before' ? this.translate : undefined)
          .filter(
            (step) =>
              step.kind !== 'return' && placeOf(step.conditions, step.caughtBy !== null) === place
          )
          .map(({ name }) => name)
      const lists = { before: names('before'), after: names('after') }
      const window = (list: string[]) => {
        const from = lists.before.findIndex((name, at) => name !== lists.after[at])
        return list.slice(Math.max(0, from - 1), Math.max(0, from - 1) + MAX_ORDER)
      }
      const steps = { before: group.map((one) => one.before), after: group.map((one) => one.after) }
      this.add(
        'order_changed',
        {
          before: { ...this.side('before', steps.before), order: window(lists.before) },
          after: { ...this.side('after', steps.after), order: window(lists.after) }
        },
        { outcomes: group.map((pair) => this.outcome('reordered', pair)), steps }
      )
    }
  }

  /** Calls whose promise is waited for in another way, which decides what can run before they end. */
  private waiting(kept: StepPair[]): void {
    const changed = kept.filter(
      ({ before, after }) => before.handling !== after.handling && (waits(before) || waits(after))
    )
    for (const group of grouped(changed, (one) => `${one.before.handling} ${one.after.handling}`)) {
      const [{ before, after }] = [group[0]!]
      const steps = { before: group.map((one) => one.before), after: group.map((one) => one.after) }
      this.add(
        'wait_changed',
        {
          before: { ...this.side('before', steps.before), handling: before.handling },
          after: { ...this.side('after', steps.after), handling: after.handling }
        },
        { outcomes: group.map((pair) => this.outcome('waiting', pair)), steps },
        after.handling === 'joined'
          ? [overlap('calls_can_overlap')]
          : waits(after)
            ? []
            : [overlap('later_steps_can_start_first')]
      )
    }
  }

  /** An exit that is still there but gives something else. */
  private exits(removed: Set<PlacedStep>, added: Set<PlacedStep>): void {
    for (const before of removed) {
      const after = [...added].find((one) => one.kind === before.kind && one.place === before.place)
      if (!EXITS.has(before.kind) || !after) {
        continue
      }
      removed.delete(before)
      added.delete(after)
      const value = (side: Sides, { at }: Step) => {
        const exit = this.pair[side].module.facts.exits[at]!
        return exit.value ? { value: exit.value } : {}
      }
      this.add(
        'exit_changed',
        {
          before: { ...this.side('before', [before]), ...value('before', before) },
          after: { ...this.side('after', [after]), ...value('after', after) }
        },
        {
          outcomes: [this.outcome('touched', { before, after })],
          steps: { before: [before], after: [after] }
        }
      )
    }
  }

  /** Steps that went into a new function this one calls, or came back out of one. */
  private relocated(removed: Set<PlacedStep>, added: Set<PlacedStep>): FoundChange[] {
    const { pair, readers, translate, lone } = this
    return [
      ...relocatedSteps(pair, 'before', removed, added, (node) => readers.after.steps.of(node))(
        lone.after
      ),
      ...relocatedSteps(pair, 'after', added, removed, (node) =>
        readers.before.steps.of(node, translate)
      )(lone.before)
    ]
  }

  /** A call that is written the same and now reaches other code. */
  private targets(removed: Set<PlacedStep>, added: Set<PlacedStep>): void {
    for (const before of removed) {
      const after = [...added].find(
        (one) =>
          one.kind === 'call' &&
          one.kind === before.kind &&
          one.name === before.name &&
          one.place === before.place
      )
      if (after) {
        removed.delete(before)
        added.delete(after)
        this.add(
          'target_changed',
          { before: this.side('before', [before]), after: this.side('after', [after]) },
          {
            outcomes: [this.outcome('touched', { before, after })],
            steps: { before: [before], after: [after] }
          }
        )
      }
    }
  }

  private steps(change: 'removed' | 'added', rest: Set<PlacedStep>): void {
    const side = change === 'removed' ? 'before' : 'after'
    const family = ({ kind }: Step) =>
      EXITS.has(kind) ? 'exit' : kind === 'write' || kind === 'delete' ? 'write' : 'call'
    for (const group of grouped(
      [...rest],
      (step) => `${family(step)} ${step.kind === 'throw'}\n${step.place}`
    )) {
      const kind = `${family(group[0]!)}_${change}` as const
      const conditions = group[0]!.conditions
      const cites = conditions.flatMap(({ range, earlyExit }) =>
        earlyExit ? [] : [{ module: this.pair[side].module, range, role: 'condition' as const }]
      )
      const own = this.side(side, group, cites)
      const exit = family(group[0]!) === 'exit' && this.pair[side].module.facts.exits[group[0]!.at]
      const described = exit && exit.value ? { ...own, value: exit.value } : own
      const other = { ...this.side(side === 'before' ? 'after' : 'before', []), cites: [] }
      this.add(
        kind,
        side === 'before'
          ? { before: described, after: declared(other, this.pair.after) }
          : { before: declared(other, this.pair.before), after: described },
        {
          outcomes: group.map((step) => this.outcome(change, { [side]: step })),
          steps: { [side]: group }
        },
        kind === 'write_added'
          ? [
              {
                claim: 'write_newly_reachable',
                basis: 'conditional',
                assumptions:
                  conditions.length > 0 ? ['condition_can_differ'] : ['no_unmodeled_exit']
              }
            ]
          : []
      )
    }
  }
}

function missing(from: readonly StepCondition[], other: readonly StepCondition[]): StepCondition[] {
  return from.filter(
    ({ key, holds }) => !other.some((one) => one.key === key && one.holds === holds)
  )
}
