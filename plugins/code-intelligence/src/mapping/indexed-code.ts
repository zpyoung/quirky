import {
  functionParts,
  functionsIn,
  isMoreThanChance,
  localName,
  nameOf,
  pathName
} from '../behavior/function-matching'
import { FunctionSteps } from '../behavior/function-steps'
import { NamedValues } from '../behavior/named-values'
import { digestOf } from '../content-digest'
import type { SourceRange } from '../extraction/module-facts'
import { DownstreamEdges } from '../flow/downstream-edges'
import type { FlowBudget } from '../flow/flow-budget'
import { describe } from '../flow/flow-edge'
import { HandoffRoutes } from '../flow/handoff-routes'
import { IndexedModules, type FlowNode, type IndexedModule } from '../flow/indexed-modules'
import type { PinnedIndex } from '../flow/pinned-index'
import { PluginRoutes } from '../flow/plugin-routes'
import { linkKey } from '../resolution/link-keys'
import type { IndexStore } from '../store/index-store'
import {
  MAPPING_LIMITS,
  type CurrentPlace,
  type FunctionEvidence,
  type Reached
} from './mapping-contract'

/** More files with one body than this say nothing about which of them is meant. */
const MAX_FILES = 200

export type FunctionCall = { at: number; range: SourceRange; to: Reached[] }

/** Names lose their number among equals in every part, because the number follows the position. */
export function unnumbered(symbol: string): string {
  return symbol
    .split('>')
    .map((part) => part.replace(/#\d+$/, ''))
    .join('>')
}

/** One index, read for what a link stores and for whether that still holds. */
export class IndexedCode {
  readonly modules: IndexedModules
  readonly workspaceId: string
  /** Whether something that isn't found is really not there. */
  readonly whole: boolean
  private readonly partition: number
  private readonly downstream: DownstreamEdges
  private readonly steps: FunctionSteps

  constructor(
    { partition, record }: PinnedIndex,
    private readonly store: IndexStore,
    readonly budget: FlowBudget
  ) {
    this.partition = partition
    this.workspaceId = record.source.workspaceId
    this.whole = record.coverage.complete && record.within === null
    this.modules = new IndexedModules(store, partition, budget)
    const handoffs = new HandoffRoutes(this.modules)
    this.downstream = new DownstreamEdges(
      this.modules,
      handoffs,
      new PluginRoutes(this.modules, handoffs)
    )
    this.steps = new FunctionSteps(new NamedValues(this.modules))
  }

  /** Whether the index has a file, also when the question has no room left to read it. */
  has(path: string): boolean {
    return this.store.module(this.partition, path) !== null
  }

  /** The function a symbol names, or null when it is something that doesn't run by itself. */
  functionAt(module: IndexedModule, symbol: string | null): FlowNode | null {
    return functionsIn(module).find((node) => nameOf(node) === symbol) ?? null
  }

  /** The innermost function around some lines. */
  functionAround(module: IndexedModule, first: number, last: number): FlowNode | null {
    const around = functionsIn(module).filter((node) => {
      const [start, , end] = rangeOf(node)
      return start <= first && end >= last
    })
    // A function comes before the ones inside it, so the last of the shortest is the innermost.
    const lines = (node: FlowNode) => rangeOf(node)[2] - rangeOf(node)[0]
    return around.reduce<FlowNode | null>(
      (best, node) => (best && lines(best) < lines(node) ? best : node),
      null
    )
  }

  /** Every function with this code. `limited` when there can be more. */
  withCode(code: string): { nodes: FlowNode[]; limited: boolean } {
    const key = linkKey.code(code)
    if (this.modules.count(key, MAX_FILES + 1) > MAX_FILES) {
      return { nodes: [], limited: true }
    }
    const nodes = this.modules
      .with(key)
      .flatMap((module) => functionsIn(module).filter((node) => codeOf(node) === code))
    return { nodes, limited: this.budget.spent }
  }

  /** Other functions that nobody could tell from this one by what they do and are called. */
  twinsOf(node: FlowNode): { nodes: FlowNode[]; limited: boolean } {
    const { nodes, limited } = this.withCode(codeOf(node))
    const parts = functionParts(node, this.steps).length
    return {
      nodes: nodes.filter(
        (one) =>
          pathName(one) !== pathName(node) &&
          isMoreThanChance(localName(one) === localName(node), parts)
      ),
      limited
    }
  }

  evidenceOf(node: FlowNode, twin: boolean): FunctionEvidence {
    return {
      path: node.module.path,
      symbol: nameOf(node),
      content: node.module.contentDigest,
      code: codeOf(node),
      parts: functionParts(node, this.steps).length,
      twin
    }
  }

  /** The calls of a function in the order they are written, with those of the functions inside it. */
  callsOf(node: FlowNode, inside = true): FunctionCall[] {
    const name = nameOf(node)
    const { module } = node
    const owners = new Set(
      module.facts.symbols.flatMap(({ name: other }, at) =>
        at === node.symbol || (inside && other.startsWith(`${name}>`)) ? [at] : []
      )
    )
    const reached = new Map<number, Reached[]>()
    for (const owner of owners) {
      for (const { call, to } of this.downstream.from({ module, symbol: owner })) {
        const target = to?.symbol ? this.reachedAt(to.path, to.symbol) : null
        // Making an object also runs the constructor, whose calls are read as its own.
        if (call && target && module.facts.calls[call.at]!.owner === owner) {
          reached.set(call.at, [...(reached.get(call.at) ?? []), target])
        }
      }
    }
    return module.facts.calls
      .flatMap(({ owner, sequence, range }, at) =>
        owner !== null && owners.has(owner) ? [{ at, sequence, range }] : []
      )
      .sort((a, b) => a.sequence - b.sequence)
      .map(({ at, range }) => ({
        at,
        range,
        to: reached.get(at) ?? [{ name: this.outsideName(module, at) }]
      }))
  }

  /** What a link keeps of these calls: the first ones each, and a digest of the rest. */
  targetsOf(node: FlowNode) {
    const all = this.callsOf(node).flatMap(({ to }, call) => to.map((one) => ({ call, to: one })))
    const others = all.slice(MAPPING_LIMITS.calls)
    return {
      calls: all.slice(0, MAPPING_LIMITS.calls),
      others:
        others.length === 0
          ? null
          : digestOf(
              others.map(({ call, to }) =>
                'path' in to ? [call, to.path, unnumbered(to.symbol)] : [call, to.name]
              )
            )
    }
  }

  /** Whether a call still leads to the same code. `now` is where it leads in this index. */
  leadsTo(stored: Reached, now: Reached): boolean {
    if (!('path' in stored) || !('path' in now)) {
      return 'name' in stored && 'name' in now && stored.name === now.name
    }
    const samePlace =
      stored.path === now.path && unnumbered(stored.symbol) === unnumbered(now.symbol)
    if (stored.code === null || now.code === null) {
      return samePlace && stored.symbol === now.symbol
    }
    if (samePlace) {
      return stored.code === now.code || this.isOnlyOne(now.path, now.symbol)
    }
    // Equal code somewhere else is the same function only when it left the place it had.
    return (
      stored.code === now.code &&
      lastName(stored.symbol) === lastName(now.symbol) &&
      !this.isStillAt(stored.path, stored.symbol, stored.code)
    )
  }

  private reachedAt(path: string, symbol: string): Reached {
    const module = this.modules.at(path)
    const at = module?.symbol(symbol) ?? null
    return {
      path,
      symbol,
      code: at === null ? null : (module!.facts.symbols[at]!.code ?? null)
    }
  }

  private outsideName(module: IndexedModule, at: number): string {
    const target = module.target(module.links.calls[at]!.target)
    return `${target.to} ${describe(target) ?? ('path' in target ? target.path : '')}`
  }

  /** Whether no other function of the file has this name with another number. */
  private isOnlyOne(path: string, symbol: string): boolean {
    const symbols = this.modules.at(path)?.facts.symbols ?? []
    return symbols.filter(({ name }) => unnumbered(name) === unnumbered(symbol)).length === 1
  }

  private isStillAt(path: string, symbol: string, code: string): boolean {
    const module = this.modules.at(path)
    return module
      ? functionsIn(module).some(
          (node) => codeOf(node) === code && unnumbered(nameOf(node)) === unnumbered(symbol)
        )
      : this.has(path)
  }
}

export function lastName(symbol: string): string | undefined {
  return unnumbered(symbol).split(/[>.]/).at(-1)
}

export function rangeOf({ module, symbol }: FlowNode): SourceRange {
  return module.facts.symbols[symbol!]!.range
}

export const placeOf = (node: FlowNode): CurrentPlace => ({
  path: node.module.path,
  symbol: nameOf(node),
  range: rangeOf(node),
  contentDigest: node.module.contentDigest
})

/** Only for a function, which always has a digest of its code. */
export function codeOf({ module, symbol }: FlowNode): string {
  return module.facts.symbols[symbol!]!.code!
}
