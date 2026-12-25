import type { Node } from '@babel/types'
import type {
  Condition,
  Declaration,
  FactState,
  GuardFact,
  ModuleFacts,
  Reference,
  RegionFact,
  SourceRange,
  SymbolKind
} from './module-facts'
import type { LexicalScope } from './lexical-scope'
import { runtimeDigest } from './runtime-code'
import type { SourceText } from './source-text'

/** Where the walk is: the running symbol, the branch it is in and what names and `this` mean. */
export type Frame = {
  scope: LexicalScope
  owner: number | null
  region: number | null
  self: Reference | null
}

export type NewSymbol = Pick<
  Declaration,
  'name' | 'kind' | 'member' | 'static' | 'sealed' | 'async' | 'code'
> & {
  node: Pick<Node, 'start' | 'end'>
  parent?: number | null
  signature: string | null
  digest?: string
}

export function emptyFacts(state: FactState): ModuleFacts {
  return {
    state,
    code: null,
    symbols: [],
    imports: [],
    exports: [],
    commonJs: false,
    calls: [],
    guards: [],
    regions: [],
    exits: [],
    jumps: [],
    effects: [],
    statements: [],
    tests: [],
    handoffs: []
  }
}

/** Collects the facts of one file and hands out their numbers. */
export class FactRecorder {
  readonly facts = emptyFacts('indexed')
  private readonly names = new Map<string, number>()
  private steps = 0

  constructor(readonly source: SourceText) {}

  symbol({ node, name, parent = null, digest, ...rest }: NewSymbol): number {
    const uses = (this.names.get(name) ?? 0) + 1
    this.names.set(name, uses)
    this.facts.symbols.push({
      ...rest,
      name: uses === 1 ? name : `${name}#${uses}`,
      parent,
      range: this.source.range(node),
      digest: digest ?? this.source.digest(node)
    })
    return this.facts.symbols.length - 1
  }

  nameOf(symbol: number): string {
    return this.facts.symbols[symbol]!.name
  }

  kindOf(symbol: number): SymbolKind {
    return this.facts.symbols[symbol]!.kind
  }

  step({ owner, region }: Frame, node: Node) {
    return { owner, region, sequence: this.steps++, range: this.source.range(node) }
  }

  statement({ owner }: Frame, node: Node): void {
    // Half a digest, because a file has many statements and the function's own digest is whole.
    const code = runtimeDigest(node, { outline: true }).slice(0, 8)
    this.facts.statements.push({ owner, range: this.source.range(node), code })
  }

  guard(
    kind: GuardFact['kind'],
    { owner, region }: Frame,
    predicate: Node,
    condition: Condition,
    loop: Pick<GuardFact, 'each' | 'counted'> = {}
  ): number {
    this.facts.guards.push({
      kind,
      owner,
      region,
      range: this.source.range(predicate),
      digest: this.source.digest(predicate),
      condition,
      ...loop
    })
    return this.facts.guards.length - 1
  }

  /** The frame inside a new region. */
  region(kind: RegionFact['kind'], frame: Frame, node: Node, guard: number | null = null): Frame {
    const range: SourceRange = this.source.range(node)
    const { owner, region } = frame
    this.facts.regions.push({ kind, owner, region, guard, range })
    return { ...frame, region: this.facts.regions.length - 1 }
  }

  /** Drops the branches `record` opened when nothing was recorded inside them, such as `a && b`. */
  keepIfUsed(record: () => void): void {
    const { guards, regions, imports, symbols, statements } = this.facts
    const before = [guards.length, regions.length] as const
    const used = () => this.steps + imports.length + symbols.length + statements.length
    const start = used()
    record()
    if (used() === start) {
      guards.length = before[0]
      regions.length = before[1]
    }
  }
}
