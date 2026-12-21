import { createHash } from 'node:crypto'
import {
  canonicalActivationPins,
  LOCAL_MODULE_ACTIVATION_PLAN_VERSION,
  mostDisruptive,
  requiredConsent,
  type LocalModuleActivationAction,
  type LocalModuleActivationGroup,
  type LocalModuleActivationPlan,
  type LocalModuleExplanation,
  type LocalModulePlanSource,
  type LocalModuleStateRisk,
  type LocalModuleWindowEntry
} from '../../shared/local-modules/activation-plan'
import type {
  LocalModuleBuild,
  LocalModuleCompiledEntry,
  LocalModuleEntry,
  LocalModuleGraph
} from '../../shared/local-modules/artifacts'
import {
  effectiveGraph,
  ENTRIES,
  facts,
  MAX_CHAINS,
  moduleTarget,
  PURE_SERVICE_MODULES,
  walkImporters,
  type InstalledFacts
} from './activation-graph-walk'
import { GraphPlanError, planGraph } from './graph-plan'

export { moduleTarget } from './activation-graph-walk'

const RISKS: Record<LocalModuleActivationAction, LocalModuleStateRisk[]> = {
  refresh: [],
  remount: ['component-state', 'unsaved-draft'],
  'replace-service': ['worker-request'],
  'reload-windows': [
    'window-document',
    'component-state',
    'unsaved-draft',
    'editor-model',
    'store',
    'terminal',
    'agent-session',
    'browser-contents'
  ],
  'isolated-build': [],
  blocked: []
}

const ALTERNATIVES: Record<LocalModuleActivationAction, LocalModuleActivationAction[]> = {
  refresh: [],
  remount: ['reload-windows', 'isolated-build'],
  'replace-service': ['isolated-build'],
  'reload-windows': ['isolated-build'],
  'isolated-build': [],
  blocked: []
}

type Classified = {
  id: string
  owner: string
  action: LocalModuleActivationAction
  reason: string
  chains: string[][]
  windows: Set<LocalModuleWindowEntry>
}

function familySignatures(entry: LocalModuleEntry | undefined): Map<string, string> {
  return new Map((entry?.families ?? []).map(({ name, signature }) => [name, signature]))
}

function hookSignatureChanged(
  previous: LocalModuleEntry | undefined,
  next: LocalModuleCompiledEntry
): boolean {
  const before = familySignatures(previous)
  for (const [name, signature] of familySignatures(next)) {
    const old = before.get(name)
    if (old !== undefined && old !== signature) {
      return true
    }
  }
  return false
}

function classify(
  graph: LocalModuleGraph,
  known: InstalledFacts,
  installedGraph: LocalModuleGraph,
  owner: string,
  entry: LocalModuleCompiledEntry,
  previous: LocalModuleEntry | undefined
): Classified {
  const { id } = entry
  const installed = Object.hasOwn(installedGraph.modules, id)
    ? installedGraph.modules[id]
    : undefined
  const target = moduleTarget(id, installed?.kind ?? entry.kind)
  const walk = walkImporters(graph, known.reverse, id, entry.kind)
  const base = { id, owner, windows: walk.windows }
  if (target === 'worker') {
    return installed?.kind === 'worker'
      ? {
          ...base,
          action: 'replace-service',
          reason: PURE_SERVICE_MODULES.has(id)
            ? `${id} runs in a routed worker with no host resources; new requests use it automatically.`
            : `${id} runs in a routed worker.`,
          chains: []
        }
      : {
          ...base,
          action: 'isolated-build',
          reason: `${id} is a worker the installed host does not route; build it in an isolated host.`,
          chains: [[id]]
        }
  }
  if (target !== 'renderer') {
    return {
      ...base,
      action: 'isolated-build',
      reason: `${id} runs in the ${target} target, which only an isolated build can replace.`,
      chains: [[id]]
    }
  }
  if (known.variants.has(id)) {
    return {
      ...base,
      action: 'reload-windows',
      reason: `${id} also loads through ${known.variants.get(id)?.join(', ')}, which only a fresh boot can rebind.`,
      chains: [[id]]
    }
  }
  if (walk.chains.length > 0) {
    const [first] = walk.chains
    const root = first?.[0] ?? id
    const why =
      graph.modules[root]?.reason ??
      (graph.modules[root]?.families?.some((family) => family.forceReset)
        ? 'an importer requires a component reset'
        : 'protected initialization')
    const unbootable =
      installedGraph.boot === true
        ? walk.chains.find(([blocking]) => {
            const candidate = blocking === undefined ? undefined : installedGraph.modules[blocking]
            return candidate?.kind === 'root' && candidate.bootFactory !== true
          })
        : undefined
    if (unbootable) {
      return {
        ...base,
        action: 'isolated-build',
        reason: `Changing ${id} reaches ${unbootable[0]}, which a window boot cannot evaluate from local source (${why}); build it in an isolated host.`,
        chains: [unbootable]
      }
    }
    return {
      ...base,
      action: 'reload-windows',
      reason:
        root === id
          ? `${id} runs at startup (${why}); reload the windows that evaluate it.`
          : `Changing ${id} reaches ${root} (${why}); reload the windows that evaluate it.`,
      chains: walk.chains
    }
  }
  const forceReset =
    entry.families?.some((family) => family.forceReset) ||
    previous?.families?.some((family) => family.forceReset)
  if (forceReset || hookSignatureChanged(previous, entry)) {
    return {
      ...base,
      action: entry.kind === 'component' ? 'remount' : 'reload-windows',
      reason: forceReset
        ? `${id} uses a hook React cannot refresh in place; its mounted instances reset.`
        : `${id} changed a component's hooks; its mounted instances reset.`,
      chains: [[id]]
    }
  }
  return { ...base, action: 'refresh', reason: `${id} refreshes in place.`, chains: [] }
}

/** Connected sets of changed modules: two changes that import one another share a route. */
function connectedSets(
  changes: Classified[],
  builds: Map<string, LocalModuleBuild>
): Classified[][] {
  const index = new Map(changes.map((change, position) => [change.id, position]))
  const parent = changes.map((_, position) => position)
  const find = (position: number): number => {
    while (parent[position] !== position) {
      position = parent[position] = parent[parent[position] ?? position] ?? position
    }
    return position
  }
  for (const build of builds.values()) {
    for (const entry of build.modules) {
      const from = index.get(entry.id)
      for (const edge of entry.imports) {
        const to = index.get(edge.key)
        if (from !== undefined && to !== undefined) {
          parent[find(from)] = find(to)
        }
      }
    }
  }
  const sets = new Map<number, Classified[]>()
  changes.forEach((change, position) => {
    const root = find(position)
    sets.set(root, [...(sets.get(root) ?? []), change])
  })
  return [...sets.values()]
}

function toGroup(set: Classified[], blocker?: GraphPlanError): LocalModuleActivationGroup {
  const action = blocker ? 'blocked' : mostDisruptive(set.map((change) => change.action))
  const deciding = set.filter((change) => change.action === action)
  const chains = blocker
    ? [blocker.importChain ?? []]
    : deciding
        .flatMap((change) => change.chains)
        .sort((left, right) => left.length - right.length || (left.join() < right.join() ? -1 : 1))
        .slice(0, MAX_CHAINS)
  const windows = new Set(set.flatMap((change) => [...change.windows]))
  return {
    moduleIds: set.map(({ id }) => id).sort(),
    action,
    reason: blocker?.message ?? deciding.map((change) => change.reason).join(' '),
    chain: chains[0] ?? [],
    chains,
    owners: [...new Set(set.map(({ owner }) => owner))].sort(),
    windows: ENTRIES.map(([, window]) => window).filter((window) => windows.has(window)),
    services: action === 'replace-service' ? set.map(({ id }) => id).sort() : [],
    stateAtRisk: RISKS[action],
    missingCapabilities: [],
    alternatives: ALTERNATIVES[action]
  }
}

export type ActivationVersion = { build: LocalModuleBuild; epoch: number }

export type ActivationPlanInput = {
  graph: LocalModuleGraph
  revision: number
  /** Protected overlays already approved for a boot; they stay linkable while unchanged. */
  bootApproved?: ReadonlyMap<string, string>
  /** Every binding proposed for the next graph, including unchanged ones. */
  versions: ReadonlyMap<string, ActivationVersion>
  /** The builds currently live, to tell a changed module from an unchanged one. */
  active: ReadonlyMap<string, LocalModuleBuild>
}

type Change = { owner: string; entry: LocalModuleCompiledEntry; previous?: LocalModuleEntry }

/**
 * Every module whose effective implementation differs from what is live, including an overlay
 * that a save restored to installed bytes: that restoration is a change to the installed entry.
 */
function changedEntries(
  graph: LocalModuleGraph,
  versions: ReadonlyMap<string, ActivationVersion>,
  active: ReadonlyMap<string, LocalModuleBuild>
): Change[] {
  const live = new Map<string, LocalModuleCompiledEntry>()
  for (const build of active.values()) {
    for (const entry of build.modules) {
      live.set(entry.id, entry)
    }
  }
  const changes: Change[] = []
  for (const [owner, { build }] of versions) {
    const proposed = new Set<string>()
    for (const entry of build.modules) {
      proposed.add(entry.id)
      const previous = live.get(entry.id) ?? graph.modules[entry.id]
      if (previous?.digest !== entry.digest) {
        changes.push({ owner, entry, previous })
      }
    }
    for (const entry of active.get(owner)?.modules ?? []) {
      const installed = Object.hasOwn(graph.modules, entry.id) ? graph.modules[entry.id] : undefined
      if (!proposed.has(entry.id) && installed && installed.digest !== entry.digest) {
        changes.push({
          owner,
          entry: { ...installed, body: '', hash: installed.digest },
          previous: entry
        })
      }
    }
  }
  return changes
}

/**
 * Decides how each connected set of changed modules can take effect, without executing anything.
 * The plan ID pins the installed build, graph revision, source digests and grant epochs, so any
 * change to those after approval makes the approval stale.
 */
export function planActivation({
  graph,
  revision,
  versions,
  active,
  bootApproved = new Map()
}: ActivationPlanInput): LocalModuleActivationPlan {
  const installedFactsForGraph = facts(graph)
  const changed = changedEntries(graph, versions, active)
  const effective = effectiveGraph(graph, installedFactsForGraph, [
    [...active.values()].flatMap((build) => build.modules),
    changed.map(({ entry }) => entry)
  ])
  const changes = changed.map(({ owner, entry, previous }) =>
    classify(effective.graph, effective.known, graph, owner, entry, previous)
  )
  const known = installedFactsForGraph
  const builds = new Map([...versions].map(([id, { build }]) => [id, build]))
  const sets = connectedSets(changes, builds)
  const refreshable = new Set(
    sets
      .filter((set) => set.every(({ action }) => action === 'refresh' || action === 'remount'))
      .flat()
      .map(({ id }) => id)
  )
  let blocker: GraphPlanError | undefined
  if (refreshable.size > 0) {
    const unchangedOrLive = new Set(
      changes.map(({ id }) => id).filter((id) => !refreshable.has(id))
    )
    const live = new Map(
      [...active.values()].flatMap((build) => build.modules).map((entry) => [entry.id, entry])
    )
    // modules held back keep their live overlay, not the installed one, while the rest is linked
    const partial = new Map(
      [...builds].map(([id, build]) => [
        id,
        {
          ...build,
          modules: build.modules.flatMap((entry) => {
            if (!unchangedOrLive.has(entry.id)) {
              return [entry]
            }
            const kept = live.get(entry.id)
            return kept ? [kept] : []
          })
        }
      ])
    )
    try {
      planGraph(graph, partial, { bootApproved })
    } catch (error) {
      if (!(error instanceof GraphPlanError)) {
        throw error
      }
      blocker = error
    }
  }
  const groups = sets
    .map((set) =>
      toGroup(
        set,
        blocker &&
          set.some(
            ({ id, owner }) =>
              refreshable.has(id) &&
              (blocker.dependentBindingIds.length === 0 ||
                blocker.dependentBindingIds.includes(owner))
          )
          ? blocker
          : undefined
      )
    )
    .sort((left, right) => (left.moduleIds[0] ?? '').localeCompare(right.moduleIds[0] ?? ''))
  const sources: LocalModulePlanSource[] = [...versions]
    .map(([bindingId, { build, epoch }]) => ({
      bindingId,
      epoch,
      digests: build.modules.map(({ id, digest }) => ({ id, digest }))
    }))
    .sort((left, right) => (left.bindingId < right.bindingId ? -1 : 1))
  const pins = { installedBuild: known.digest, graphRevision: revision, sources, groups }
  const action = mostDisruptive(groups.map((group) => group.action))
  return {
    version: LOCAL_MODULE_ACTIVATION_PLAN_VERSION,
    id: createHash('sha256').update(canonicalActivationPins(pins)).digest('hex'),
    ...pins,
    action,
    consent: requiredConsent(groups),
    automatic: groups.every(
      (group) =>
        group.action === 'refresh' ||
        (group.action === 'replace-service' &&
          group.services.every((service) => PURE_SERVICE_MODULES.has(service)))
    )
  }
}

/** Installed classification of one module, and the cheapest route a compatible edit to it takes. */
export function explainModule(graph: LocalModuleGraph, id: string): LocalModuleExplanation {
  const known = facts(graph)
  const installed = Object.hasOwn(graph.modules, id) ? graph.modules[id] : undefined
  const variants = known.variants.get(id) ?? []
  const importers = known.reverse.get(id)?.length ?? 0
  if (!installed) {
    return {
      moduleId: id,
      target: moduleTarget(id),
      installed: false,
      loaderVariants: variants,
      importers,
      action: moduleTarget(id) === 'renderer' ? 'refresh' : 'isolated-build',
      chain: [],
      windows: []
    }
  }
  const change = classify(
    graph,
    known,
    graph,
    'installed',
    { ...installed, body: '', hash: installed.digest },
    installed
  )
  return {
    moduleId: id,
    target: moduleTarget(id, installed.kind),
    installed: true,
    digest: installed.digest,
    kind: installed.kind,
    reason: installed.reason,
    line: installed.line,
    loaderVariants: variants,
    importers,
    action: change.action,
    chain: change.chains[0] ?? [],
    windows: ENTRIES.map(([, window]) => window).filter((window) => change.windows.has(window))
  }
}
