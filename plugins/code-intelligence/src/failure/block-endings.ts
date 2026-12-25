import type { ModuleFacts, SourceRange } from '../extraction/module-facts'
import { isWithin, regionsAround, tryStatementOf } from '../flow/region-tree'
import type { Recovery } from './failure-contract'

export type Ending = Recovery['ends'][number]
/** Every way a block can end, with the statement that ends it so. */
export type Endings = ReadonlyMap<Ending, SourceRange | null>

type Exit = { ends: Ending; region: number | null; sequence: number; range: SourceRange }

const JUMPS = { break: 'leaves_loop', continue: 'next_turn' } as const

function without(endings: Endings, ending: Ending): Map<Ending, SourceRange | null> {
  const rest = new Map(endings)
  rest.delete(ending)
  return rest
}

function union(...all: Endings[]): Map<Ending, SourceRange | null> {
  // The first statement in the source stands for its kind.
  return new Map(all.toReversed().flatMap((endings) => [...endings]))
}

const GOES_ON: Endings = new Map([['continues', null]])

/** Says how the blocks of one function can end, from its returns, throws and jumps. */
export class BlockEndings {
  readonly exits: readonly Exit[]

  constructor(
    private readonly facts: ModuleFacts,
    private readonly owner: number | null
  ) {
    const { exits, jumps } = facts
    this.exits = [
      ...exits.map((exit) => ({
        ...exit,
        // `return Promise.reject(…)` fails like a `throw`.
        ends:
          exit.kind === 'throw' ||
          (exit.value?.is === 'call' && exit.value.label === 'Promise.reject')
            ? ('throws' as const)
            : ('returns' as const)
      })),
      ...jumps.map((jump) => ({
        ...jump,
        ends: jump.labelled
          ? ('jumps_to_label' as const)
          : jump.kind === 'break' && this.isInSwitch(jump.region)
            ? ('leaves_switch' as const)
            : JUMPS[jump.kind]
      }))
    ]
      .filter((one) => one.owner === owner)
      .sort((a, b) => a.sequence - b.sequence)
  }

  private isInSwitch(region: number | null): boolean {
    const { regions } = this.facts
    const kinds = [...regionsAround(regions, region)].map((at) => regions[at]!.kind)
    return kinds.find((kind) => kind === 'loop' || kind === 'case' || kind === 'default') !== 'loop'
  }

  /** How a region can end. `null` is the whole function. */
  of(region: number | null): Endings {
    const ends = new Map<Ending, SourceRange | null>()
    for (const part of this.parts(region)) {
      for (const [ending, range] of part) {
        if (ending !== 'continues' && !ends.has(ending)) {
          ends.set(ending, range)
        }
      }
      if (!part.has('continues')) {
        return ends
      }
    }
    return ends.set('continues', null)
  }

  /** The statements of a region that can end it, in the order they are written. */
  private parts(region: number | null): Endings[] {
    const { regions } = this.facts
    const own = this.exits.flatMap((exit) =>
      exit.region === region
        ? [{ sequence: exit.sequence, ends: new Map([[exit.ends, exit.range]]) }]
        : []
    )
    const children = new Map<string, { sequence: number; members: number[] }>()
    for (const [at, child] of regions.entries()) {
      const first =
        child.region === region && child.owner === this.owner
          ? this.exits.find((exit) => isWithin(regions, exit.region, at))
          : undefined
      if (!first) {
        continue
      }
      const key = this.statementOf(at)
      const known = children.get(key)
      children.set(key, {
        sequence: Math.min(first.sequence, known?.sequence ?? Infinity),
        members: [...(known?.members ?? []), at]
      })
    }
    return [
      ...own,
      ...[...children.values()].map(({ sequence, members }) => ({
        sequence,
        ends: this.statement(members)
      }))
    ]
      .sort((a, b) => a.sequence - b.sequence)
      .map(({ ends }) => ends)
  }

  /** The same for regions that belong to one statement. */
  private statementOf(at: number): string {
    const { kind, guard } = this.facts.regions[at]!
    switch (kind) {
      case 'try':
      case 'catch':
      case 'finally':
        return `try ${tryStatementOf(this.facts.regions, at)?.tried ?? at}`
      case 'case':
      case 'default':
        return 'switch'
      default:
        return `guard ${guard ?? `loop ${at}`}`
    }
  }

  private statement(members: readonly number[]): Endings {
    const { regions, guards } = this.facts
    const [first] = members
    const { kind, guard } = regions[first!]!
    switch (kind) {
      case 'true':
      case 'false': {
        const other = regions.findIndex((one, at) => one.guard === guard && at !== first)
        return union(this.of(first!), other === -1 ? GOES_ON : this.of(other))
      }
      case 'loop': {
        const body = this.of(first!)
        const asked = guard === null ? null : guards[guard]!.condition
        const [term] = asked?.terms ?? []
        const endless =
          guard === null ||
          (asked?.join === 'one' &&
            term?.left.is === 'constant' &&
            (term.left.value === 'true') !== (asked.negated === true))
        const after = without(without(without(body, 'next_turn'), 'leaves_loop'), 'continues')
        return endless && !body.has('leaves_loop') ? after : union(after, GOES_ON)
      }
      case 'case':
      case 'default':
        return union(...members.map((at) => without(this.of(at), 'leaves_switch')), GOES_ON)
      case 'try':
      case 'catch':
      case 'finally': {
        const { tried, handler, finalizer } = tryStatementOf(regions, first!)!
        const attempt = this.of(tried)
        const body =
          handler === null ? attempt : union(without(attempt, 'throws'), this.of(handler))
        const last = finalizer === null ? GOES_ON : this.of(finalizer)
        // What ends a `finally` replaces how the rest ended.
        return last.has('continues') ? union(body, without(last, 'continues')) : last
      }
      case 'nullish':
        return GOES_ON
    }
  }
}
