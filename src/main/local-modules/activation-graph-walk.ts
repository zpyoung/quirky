import { createHash } from 'node:crypto'
import type {
  LocalModuleTarget,
  LocalModuleWindowEntry
} from '../../shared/local-modules/activation-plan'
import type { LocalModuleEntry, LocalModuleGraph } from '../../shared/local-modules/artifacts'
import { LOCAL_MODULE_SERVICES } from '../../shared/local-modules/services'
import { protectedRoot } from './graph-plan'
import { isSourceImportKey, resolveImportKey, sourceModuleId } from './module-resolution'

/** Graph facts the activation planner walks: importer indexes, effective overlays and targets. */
const RENDERER = 'src/renderer/src/'
export const ENTRIES: readonly [string, LocalModuleWindowEntry][] = [
  [`${RENDERER}main.tsx`, 'index'],
  [`${RENDERER}popout.tsx`, 'popout'],
  [`${RENDERER}space.tsx`, 'space']
]
export const MAX_CHAINS = 16

export type Reverse = Map<string, { importer: string; lazy: boolean }[]>
export type InstalledFacts = { digest: string; reverse: Reverse; variants: Map<string, string[]> }
const installedFacts = new WeakMap<LocalModuleGraph, InstalledFacts>()
export const PURE_SERVICE_MODULES: ReadonlySet<string> = new Set(
  LOCAL_MODULE_SERVICES.filter(({ capabilities }) =>
    capabilities.every((capability) => capability === 'pure')
  ).map(({ moduleId }) => moduleId)
)

function addImporters(
  reverse: Reverse,
  entry: LocalModuleEntry,
  resolve: (key: string) => string = (key) => key
): void {
  for (const edge of entry.imports) {
    if (isSourceImportKey(edge.key)) {
      const key = resolve(edge.key)
      const list = reverse.get(key) ?? []
      list.push({ importer: entry.id, lazy: edge.lazy === true })
      reverse.set(key, list)
    }
  }
}

export function facts(graph: LocalModuleGraph): InstalledFacts {
  let known = installedFacts.get(graph)
  if (known) {
    return known
  }
  const reverse: Reverse = new Map()
  const variants = new Map<string, string[]>()
  for (const id of Object.keys(graph.modules).sort()) {
    const entry = graph.modules[id]
    if (entry) {
      addImporters(reverse, entry)
    }
    const source = sourceModuleId(id)
    if (source !== id) {
      variants.set(source, [...(variants.get(source) ?? []), id])
    }
  }
  const digest = createHash('sha256').update(JSON.stringify(graph)).digest('hex')
  known = { digest, reverse, variants }
  installedFacts.set(graph, known)
  return known
}

/**
 * The graph a change actually lands in: installed entries overridden by every live overlay and
 * then by the proposed ones, so an import a live overlay added is part of every importer path.
 */
export function effectiveGraph(
  graph: LocalModuleGraph,
  known: InstalledFacts,
  layers: readonly Iterable<LocalModuleEntry>[]
): { graph: LocalModuleGraph; known: InstalledFacts } {
  const overrides = new Map<string, LocalModuleEntry>()
  for (const layer of layers) {
    for (const entry of layer) {
      overrides.set(entry.id, entry)
    }
  }
  if (overrides.size === 0) {
    return { graph, known }
  }
  const modules = { ...graph.modules, ...Object.fromEntries(overrides) }
  const has = (id: string) => Object.hasOwn(modules, id)
  const reverse: Reverse = new Map()
  for (const [key, importers] of known.reverse) {
    const kept = importers.filter(({ importer }) => !overrides.has(importer))
    if (kept.length) {
      reverse.set(key, kept)
    }
  }
  for (const entry of overrides.values()) {
    addImporters(
      reverse,
      entry,
      (key) => resolveImportKey({ spec: key, key, names: [] }, has) ?? key
    )
  }
  return { graph: { ...graph, modules }, known: { ...known, reverse } }
}

/** The process a source file runs in, from its repo-relative path. */
export function moduleTarget(id: string, kind?: LocalModuleEntry['kind']): LocalModuleTarget {
  const path = sourceModuleId(id)
  if (kind === 'worker' || /\.worker\.[cm]?[jt]sx?$/.test(path)) {
    return 'worker'
  }
  // dependency manifests change the host's packages, which only an isolated build may install
  if (path === 'package.json' || path === 'pnpm-lock.yaml') {
    return 'main'
  }
  if (path.startsWith('src/preload/')) {
    return 'preload'
  }
  if (path.startsWith('src/main/')) {
    return 'main'
  }
  if (path.startsWith('src/cli/')) {
    return 'cli'
  }
  if (path.startsWith('mobile/')) {
    return 'mobile'
  }
  if (path.startsWith(`${RENDERER}web/`)) {
    return 'web'
  }
  if (
    /^(?:native|swift|rust|src\/native)\//.test(path) ||
    /\.(?:swift|rs|node|mm?|c|cc|cpp)$/.test(path)
  ) {
    return 'native'
  }
  return 'renderer'
}

export type Walk = { chains: string[][]; windows: Set<LocalModuleWindowEntry> }

/**
 * Walks every non-lazy importer path from `id`. Paths stop at components and stateful owners,
 * which accept the update; every protected root reached yields its own shortest chain, listed
 * importer first like the graph planner's diagnostics.
 */
export function walkImporters(
  graph: LocalModuleGraph,
  reverse: Reverse,
  id: string,
  kind: LocalModuleEntry['kind']
): Walk {
  const parent = new Map<string, string | undefined>([[id, undefined]])
  const queue = [id]
  const blocked: string[] = []
  for (const current of queue) {
    const entry = graph.modules[current]
    // Remount consent names the edited module, not a different component its edit re-evaluates.
    const resetsImporter = current !== id && entry?.families?.some((family) => family.forceReset)
    if (resetsImporter || (entry && protectedRoot(entry)) || (current === id && kind === 'root')) {
      blocked.push(current)
      continue
    }
    const accepting = current === id ? kind : entry?.kind
    // the style runtime replaces stylesheets in place, so importers of a stylesheet never re-run
    if (accepting !== undefined && accepting !== 'helper') {
      continue
    }
    for (const { importer, lazy } of reverse.get(current) ?? []) {
      if (!lazy && !parent.has(importer)) {
        parent.set(importer, current)
        queue.push(importer)
      }
    }
  }
  const chains = blocked.slice(0, MAX_CHAINS).map((root) => {
    const chain: string[] = []
    for (let node: string | undefined = root; node !== undefined; node = parent.get(node)) {
      chain.push(node)
    }
    return chain
  })
  return { chains, windows: reachingEntries(reverse, id) }
}

/** Entries whose window evaluates `id`, through any importer, lazy or not. */
export function reachingEntries(reverse: Reverse, id: string): Set<LocalModuleWindowEntry> {
  const seen = new Set([id])
  const queue = [id]
  for (const current of queue) {
    for (const { importer } of reverse.get(current) ?? []) {
      if (!seen.has(importer)) {
        seen.add(importer)
        queue.push(importer)
      }
    }
  }
  return new Set(ENTRIES.filter(([entry]) => seen.has(entry)).map(([, window]) => window))
}
