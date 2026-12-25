import { digestOf } from '../content-digest'
import {
  moduleContractSchema,
  moduleFactsSchema,
  type ModuleContract
} from '../extraction/module-facts'
import { linkModule } from '../resolution/module-linker'
import type { ModuleResolution, ModuleResolver } from '../resolution/module-resolver'
import { MissingShard, type Build, type IndexStore } from '../store/index-store'
import {
  linksOutline,
  linksShard,
  type FactsOutline,
  type LinksOutline
} from '../store/module-shards'

export type CapturedModule = {
  path: string
  contentDigest: string
  factsKey: string
  facts: number
  outline: FactsOutline
}

/** How many contracts stay parsed. The rest are read from the store again when needed. */
const CONTRACTS_IN_MEMORY = 512

/** Links modules against each other and reuses links whose every dependency still offers the same. */
export class ModuleLinking {
  private readonly contracts = new Map<string, ModuleContract>()
  private readonly interfaces = new Map<string, string>()
  private readonly resolutions = new Map<string, (specifier: string) => ModuleResolution>()

  constructor(
    private readonly store: IndexStore,
    private readonly build: Build,
    private readonly modules: ReadonlyMap<string, CapturedModule>,
    private readonly resolver: ModuleResolver
  ) {}

  link(module: CapturedModule): { links: number; outline: LinksOutline; reused: boolean } {
    const { path, outline } = module
    const resolve = this.resolverFor(path)
    const recipe = digestOf([
      module.factsKey,
      path,
      outline.specifiers.map((specifier) => [specifier, resolve(specifier)])
    ])
    const known = this.store.claimByRecipe(this.build, recipe, (stored) =>
      linksOutline
        .parse(stored)
        .dependencies.every(
          ([at, offered]) => this.modules.has(at) && this.interfaceDigest(at) === offered
        )
    )
    if (known) {
      return { links: known.id, outline: linksOutline.parse(known.outline), reused: true }
    }
    const body = this.store.body(module.facts)
    if (body === null) {
      throw new MissingShard()
    }
    const facts = moduleFactsSchema.parse(body)
    const { links, consulted } = linkModule(path, facts, {
      contract: (at) => this.contract(at),
      resolve: (importer, specifier) => this.resolverFor(importer)(specifier)
    })
    const dependencies = consulted.map((at): [string, string] => [at, this.interfaceDigest(at)])
    const shard = linksShard(recipe, dependencies, links, { path, facts })
    return {
      links: this.store.save(this.build, 'links', shard),
      outline: shard.outline,
      reused: false
    }
  }

  /** What importers can notice about a module: its contract and where its re-exports lead. */
  private interfaceDigest(path: string): string {
    const known = this.interfaces.get(path)
    if (known !== undefined) {
      return known
    }
    const { outline } = this.modules.get(path)!
    const resolve = this.resolverFor(path)
    const digest = digestOf([
      outline.contract,
      outline.contractSpecifiers.map((specifier) => resolve(specifier))
    ])
    this.interfaces.set(path, digest)
    return digest
  }

  private contract(path: string): ModuleContract | null {
    const module = this.modules.get(path)
    if (!module) {
      return null
    }
    const known = this.contracts.get(path)
    const contract = known ?? moduleContractSchema.parse(this.store.contract(module.facts))
    // The map keeps insertion order, so the first entry is the least recently used one.
    this.contracts.delete(path)
    this.contracts.set(path, contract)
    if (this.contracts.size > CONTRACTS_IN_MEMORY) {
      this.contracts.delete(this.contracts.keys().next().value ?? path)
    }
    return contract
  }

  private resolverFor(path: string): (specifier: string) => ModuleResolution {
    const known = this.resolutions.get(path)
    if (known) {
      return known
    }
    const resolve = this.resolver.from(path)
    const answers = new Map<string, ModuleResolution>()
    const remembered = (specifier: string) => {
      const answer = answers.get(specifier) ?? resolve(specifier)
      answers.set(specifier, answer)
      return answer
    }
    this.resolutions.set(path, remembered)
    return remembered
  }
}
