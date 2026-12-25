import type { SourceRange, StatementFact } from '../extraction/module-facts'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import type { SideName } from './behavior-contract'
import { basisUnknowns, citeOf, type FoundChange, type FoundSide } from './found-change'
import { nameOf, type FunctionPair } from './function-matching'
import { overlaps } from './source-ranges'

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

function statementsOf({ module, symbol }: FlowNode): StatementFact[] {
  return module.facts.statements.filter(({ owner }) => owner === symbol)
}

function without(own: readonly StatementFact[], other: readonly StatementFact[]): StatementFact[] {
  const left = Map.groupBy(other, ({ code }) => code)
  return own.filter(({ code }) => left.get(code)?.pop() === undefined)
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
    if (codeOf(before) === codeOf(after)) {
      return []
    }
    const [old, now] = [statementsOf(before), statementsOf(after)]
    const gone = without(old, now)
    const come = without(now, old)
    const rest = {
      before: gone.filter(({ range }) => !explained.has(before.module, range)),
      after: come.filter(({ range }) => !explained.has(after.module, range))
    }
    // Top-level code also differs when a function in the file does, which has a change of its own.
    const silent =
      gone.length + come.length === 0 &&
      after.symbol !== null &&
      !touched.has(keyOf(before)) &&
      !touched.has(keyOf(after))
    if (rest.before.length + rest.after.length === 0 && !silent) {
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
        before: side(before, rest.before),
        after: side(after, rest.after),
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
            : [...unknown('before', before, rest.before), ...unknown('after', after, rest.after)])
        ]
      }
    ]
  })
}

function keyOf(node: FlowNode | undefined): string {
  return node ? `${node.module.path}#${node.symbol ?? ''}#${node.module.contentDigest}` : ''
}
