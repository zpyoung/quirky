import { z } from 'zod'
import { digestOf, digestSchema } from '../content-digest'
import { moduleContract } from '../extraction/module-contract'
import { EXTRACTOR_VERSION, type ModuleFacts } from '../extraction/module-facts'
import type { SourceLanguage } from '../extraction/source-language'
import { contractRowsOf } from '../resolution/contract-rows'
import { linkKeysOf } from '../resolution/link-keys'
import type { ModuleLinks } from '../resolution/module-links'
import type { CallCounts } from './index-generation'

const count = z.int().nonnegative()

/** The little a refresh needs of every module, so facts stay on disk while others are linked. */
export const factsOutline = z.strictObject({
  state: z.enum(['indexed', 'partial', 'failed']),
  digest: digestSchema,
  /** Every specifier in the file, null for computed ones left out. */
  specifiers: z.array(z.string()),
  contract: digestSchema,
  /** The specifiers other modules can reach through the exports. */
  contractSpecifiers: z.array(z.string())
})

export const linksOutline = z.strictObject({
  digest: digestSchema,
  /** The modules this one was linked against and what they offered then. */
  dependencies: z.array(z.tuple([z.string(), digestSchema])),
  calls: z.strictObject({
    resolved: count,
    outside: count,
    ambiguous: count,
    dynamic: count,
    unresolved: count
  })
})

export type FactsOutline = z.infer<typeof factsOutline>
export type LinksOutline = z.infer<typeof linksOutline>

function specifiersIn(imports: readonly { specifier: string | null }[]): string[] {
  const named = imports.map(({ specifier }) => specifier).filter((one) => one !== null)
  return [...new Set(named)].sort()
}

/** The same text in the same language always gives the same facts, wherever the file is. */
export function factsKey(language: SourceLanguage, contentDigest: string): string {
  return digestOf([EXTRACTOR_VERSION, language, contentDigest])
}

export function factsShard(key: string, facts: ModuleFacts) {
  const contract = moduleContract(facts)
  const outline: FactsOutline = {
    state: facts.state,
    digest: digestOf(facts),
    specifiers: specifiersIn(facts.imports),
    contract: digestOf(contract),
    contractSpecifiers: specifiersIn(contract.imports)
  }
  return { key, outline, body: facts, contract }
}

function callCounts({ calls, targets }: ModuleLinks): CallCounts {
  const counts = { resolved: 0, outside: 0, ambiguous: 0, dynamic: 0, unresolved: 0 }
  for (const { target } of calls) {
    const { to } = targets[target]!
    switch (to) {
      case 'symbol':
      case 'module':
      case 'file':
        counts.resolved += 1
        break
      case 'external':
      case 'global':
        counts.outside += 1
        break
      default:
        counts[to] += 1
    }
  }
  return counts
}

export function linksShard(
  recipe: string,
  dependencies: LinksOutline['dependencies'],
  links: ModuleLinks,
  module: { path: string; facts: ModuleFacts }
) {
  const outline: LinksOutline = {
    digest: digestOf(links),
    dependencies,
    calls: callCounts(links)
  }
  const keys = linkKeysOf(module.path, module.facts, links)
  const contracts = contractRowsOf(module.path, module.facts, links)
  return { key: digestOf([recipe, dependencies]), recipe, outline, body: links, keys, contracts }
}
