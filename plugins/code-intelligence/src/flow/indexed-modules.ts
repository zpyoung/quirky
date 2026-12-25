import { posix } from 'node:path'
import { moduleFactsSchema, type ModuleFacts, type SourceRange } from '../extraction/module-facts'
import { linkKey } from '../resolution/link-keys'
import { moduleLinksSchema, type LinkTarget, type ModuleLinks } from '../resolution/module-links'
import type { IndexStore } from '../store/index-store'
import { isTestPath, surfaceOf } from './consumer-surface'
import type { FlowBudget } from './flow-budget'
import type { Citation, FlowSite } from './flow-contract'

/** More modules than anyone reads about one name. The answer says when there were more. */
const MAX_MATCHES = 200
const MAX_MANIFESTS = 200

type SymbolTarget = Extract<LinkTarget, { to: 'symbol' }>

/** One file of a generation, with its facts and links joined. */
export class IndexedModule {
  private readonly numbers: ReadonlyMap<string, number>
  readonly test: boolean

  constructor(
    readonly path: string,
    readonly contentDigest: string,
    readonly facts: ModuleFacts,
    readonly links: ModuleLinks,
    private readonly plugin: string | null
  ) {
    this.numbers = new Map(facts.symbols.map(({ name }, at) => [name, at]))
    this.test = isTestPath(path)
  }

  symbol(name: string): number | null {
    return this.numbers.get(name) ?? null
  }

  target(at: number): LinkTarget {
    return this.links.targets[at]!
  }

  site(symbol: number | null): FlowSite {
    return {
      path: this.path,
      symbol: symbol === null ? null : this.facts.symbols[symbol]!.name,
      surface: surfaceOf(this.path, this.plugin),
      ...(this.test ? { test: true } : {})
    }
  }

  cite(role: Citation['role'], range: SourceRange): Citation {
    return { role, path: this.path, contentDigest: this.contentDigest, range }
  }

  citeSymbol(symbol: number | null): Citation[] {
    return symbol === null ? [] : [this.cite('target', this.facts.symbols[symbol]!.range)]
  }
}

/** One place in the code: a function, or the module's own top level when there is no symbol. */
export type FlowNode = { module: IndexedModule; symbol: number | null }

export function nodeKey({ module, symbol }: FlowNode): string {
  return `${module.path}#${symbol ?? ''}`
}

/** A part of the generation that was there when the question started is gone. */
export class GenerationGone extends Error {}

/**
 * The modules one question reads. Each is looked up in the generation of the granted project, so no
 * hop can reach a file of another one, and nothing is kept for the next question.
 */
export class IndexedModules {
  private readonly known = new Map<string, IndexedModule>()
  private manifestList: IndexedModule[] | null = null

  constructor(
    private readonly store: IndexStore,
    private readonly partition: number,
    private readonly budget: FlowBudget
  ) {}

  /** Null when the generation has no such file, or reading it would cost too much. */
  at(path: string): IndexedModule | null {
    const known = this.known.get(path)
    if (known) {
      return known
    }
    const stored = this.store.module(this.partition, path)
    if (!stored) {
      return null
    }
    const cost = [stored.facts, stored.links].map((id) => this.store.bytes(id))
    if (cost.some((bytes) => bytes === null)) {
      throw new GenerationGone()
    }
    if (!this.budget.read(cost.reduce<number>((total, bytes) => total + (bytes ?? 0), 0))) {
      return null
    }
    const facts = moduleFactsSchema.safeParse(this.store.body(stored.facts))
    const links = moduleLinksSchema.safeParse(this.store.body(stored.links))
    if (!facts.success || !links.success) {
      throw new GenerationGone()
    }
    const plugin = facts.data.plugin
      ? facts.data.plugin.key
      : (this.manifestOf(path)?.facts.plugin?.key ?? null)
    const module = new IndexedModule(path, stored.contentDigest, facts.data, links.data, plugin)
    this.known.set(path, module)
    return module
  }

  /** The modules that carry a key. A clash of hashes can add one, so the caller checks each. */
  with(key: string): IndexedModule[] {
    return [...this.each(key)]
  }

  /** The same modules, each read when it is asked for, so that a walk can stop between two. */
  *each(key: string): Generator<IndexedModule> {
    const paths = this.store.modulesWith(this.partition, key, MAX_MATCHES + 1)
    if (paths.length > MAX_MATCHES) {
      this.budget.limits.add('matches')
    }
    for (const path of paths.slice(0, MAX_MATCHES)) {
      const module = this.at(path)
      if (module) {
        yield module
      }
    }
  }

  count(key: string, limit: number): number {
    return this.store.modulesWith(this.partition, key, limit).length
  }

  node({ path, symbol }: Pick<SymbolTarget, 'path' | 'symbol'>): FlowNode | null {
    const module = this.at(path)
    const at = module?.symbol(symbol) ?? null
    return module && at !== null ? { module, symbol: at } : null
  }

  manifests(): readonly IndexedModule[] {
    if (!this.manifestList) {
      // In place first, because reading a manifest asks which plugin it belongs to.
      const list: IndexedModule[] = (this.manifestList = [])
      const paths = this.store.modulesWith(this.partition, linkKey.manifests, MAX_MANIFESTS + 1)
      if (paths.length > MAX_MANIFESTS) {
        this.budget.limits.add('matches')
      }
      for (const path of paths.slice(0, MAX_MANIFESTS)) {
        const module = this.at(path)
        if (module?.facts.plugin) {
          list.push(module)
        }
      }
    }
    return this.manifestList
  }

  /** The manifest of the plugin a file belongs to: the one in the nearest folder above it. */
  manifestOf(path: string): IndexedModule | null {
    let nearest: IndexedModule | null = null
    for (const manifest of this.manifests()) {
      const folder = posix.dirname(manifest.path)
      const inside = folder === '.' || path.startsWith(`${folder}/`)
      if (inside && (!nearest || manifest.path.length > nearest.path.length)) {
        nearest = manifest
      }
    }
    return nearest
  }
}
