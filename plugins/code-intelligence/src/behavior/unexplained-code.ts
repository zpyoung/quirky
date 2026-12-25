import type { SourceRange, StatementFact } from '../extraction/module-facts'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import type { SideName } from './behavior-contract'
import { basisUnknowns, citeOf, type FoundChange, type FoundSide } from './found-change'
import { nameOf, type FunctionPair } from './function-matching'
import { encloses, overlaps } from './source-ranges'

const SIDES = ['before', 'after'] as const satisfies readonly SideName[]

/** Undefined for a class, whose fields are statements and whose methods are functions of their own. */
function codeOf({ module, symbol }: FlowNode): string | null | undefined {
  return symbol === null ? module.facts.code : module.facts.symbols[symbol]!.code
}

/** The places a change already points at. A declaration covers its function, so it explains nothing. */
class ExplainedRanges {
  private readonly ranges = new Map<IndexedModule, SourceRange[]>()

  constructor(changes: readonly FoundChange[]) {
    for (const { module, role, range } of changes.flatMap(({ before, after }) => [
      ...(before?.cites ?? []),
      ...(after?.cites ?? [])
    ])) {
      if (role !== 'declaration') {
        this.ranges.set(module, [...(this.ranges.get(module) ?? []), range])
      }
    }
  }

  has(module: IndexedModule, range: SourceRange): boolean {
    return (this.ranges.get(module) ?? []).some((one) => overlaps(one, range))
  }
}

/** A statement with the branches around it, and where each of those asks its condition. */
type PlacedStatement = StatementFact & { place: string; conditions: SourceRange[] }

function statementsOf({ module, symbol }: FlowNode): PlacedStatement[] {
  const { statements, regions, guards } = module.facts
  const branches = regions.flatMap(({ owner, kind, guard, range }) => {
    if (owner !== symbol || kind === 'try' || kind === 'finally') {
      return []
    }
    const asked = guard === null ? null : guards[guard]!
    const negated = asked?.condition.negated === true
    const way = kind === 'true' || kind === 'false' ? (kind === 'true') !== negated : kind
    return [{ range, name: `${way} ${asked?.condition.digest ?? ''}`, condition: asked?.range }]
  })
  return statements.flatMap((statement) => {
    if (statement.owner !== symbol) {
      return []
    }
    const around = branches.filter(({ range }) => encloses(range, statement.range))
    return [
      {
        ...statement,
        place: `${statement.code} ${around.map(({ name }) => name).join(' ')}`,
        conditions: around.flatMap(({ condition }) => (condition ? [condition] : []))
      }
    ]
  })
}

/** What only the first list has, counting repeats. */
function without<T>(own: readonly T[], other: readonly T[], key: (one: T) => string): T[] {
  const left = Map.groupBy(other, key)
  return own.filter((one) => left.get(key(one))?.pop() === undefined)
}

type Statements = Record<SideName, PlacedStatement[]>

/** Statements that only one source has, and those that both have in different branches. */
function differing(old: readonly PlacedStatement[], now: readonly PlacedStatement[]) {
  // Equal ones in the same branch go first, or a new `return` would pass for the one after it.
  const place = (one: PlacedStatement) => one.place
  const code = (one: PlacedStatement) => one.code
  const rest: Statements = { before: without(old, now, place), after: without(now, old, place) }
  const edited: Statements = {
    before: without(rest.before, rest.after, code),
    after: without(rest.after, rest.before, code)
  }
  const pool = Map.groupBy(
    rest.after.filter((one) => !edited.after.includes(one)),
    code
  )
  const moved = rest.before.flatMap((before) => {
    const after = edited.before.includes(before) ? undefined : pool.get(before.code)?.shift()
    return after ? [{ before, after }] : []
  })
  return { edited, moved }
}

/** Code that differs although no other change points at it, so that no edit goes by in silence. */
export function unexplainedCode(
  pairs: readonly FunctionPair[],
  changes: readonly FoundChange[]
): FoundChange[] {
  const explained = new ExplainedRanges(changes)
  const touched = new Set(
    changes.flatMap(({ before, after }) => [before?.node, after?.node].map(keyOf))
  )
  return pairs.flatMap(({ before, after, basis }): FoundChange[] => {
    const code = codeOf(after)
    if (code !== undefined && codeOf(before) === code) {
      return []
    }
    const { edited, moved } = differing(statementsOf(before), statementsOf(after))
    const nodes = { before, after }
    const open = (name: SideName, { range }: PlacedStatement) =>
      !explained.has(nodes[name].module, range)
    // Under a condition that was edited itself, every statement is in another branch.
    const stays = (name: SideName, { conditions }: PlacedStatement) =>
      !conditions.some((one) => edited[name].some(({ range }) => overlaps(one, range)))
    const elsewhere = moved.filter((pair) =>
      SIDES.every((name) => open(name, pair[name]) && stays(name, pair[name]))
    )
    const rest = (name: SideName) =>
      [
        ...edited[name].filter((one) => open(name, one)),
        ...elsewhere.map((pair) => pair[name])
      ].sort((a, b) => a.range[0] - b.range[0] || a.range[1] - b.range[1])
    const shown = { before: rest('before'), after: rest('after') }
    // Top-level code also differs when a function in the file does, which has a change of its own.
    const silent =
      edited.before.length + edited.after.length + moved.length === 0 &&
      after.symbol !== null &&
      code !== undefined &&
      !touched.has(keyOf(before)) &&
      !touched.has(keyOf(after))
    if (shown.before.length + shown.after.length === 0 && !silent) {
      return []
    }
    const side = (node: FlowNode, statements: readonly StatementFact[]): FoundSide => ({
      node,
      conditions: [],
      cites:
        statements.length === 0
          ? [citeOf(node)]
          : statements.map(({ range }) => ({ module: node.module, range, role: 'step' as const }))
    })
    const unknown = (name: SideName, { module }: FlowNode, [first]: readonly StatementFact[]) =>
      first
        ? [
            {
              side: name,
              reason: 'unmodeled_code' as const,
              path: module.path,
              range: first.range
            }
          ]
        : []
    const at = (node: FlowNode) => ({ path: node.module.path, range: citeOf(node).range })
    return [
      {
        kind: 'code_changed',
        basis,
        before: side(before, shown.before),
        after: side(after, shown.after),
        outcomes: [
          {
            kind: 'function',
            name: nameOf(after) || after.module.path,
            change: 'touched',
            before: at(before),
            after: at(after)
          }
        ],
        outside: false,
        inferred: [],
        unknowns: [
          ...basisUnknowns(basis),
          ...(silent
            ? [{ side: 'after' as const, reason: 'unmodeled_code' as const, ...at(after) }]
            : [...unknown('before', before, shown.before), ...unknown('after', after, shown.after)])
        ]
      }
    ]
  })
}

function keyOf(node: FlowNode | undefined): string {
  return node ? `${node.module.path}#${node.symbol ?? ''}#${node.module.contentDigest}` : ''
}
