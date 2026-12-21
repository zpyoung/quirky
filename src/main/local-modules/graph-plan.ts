import {
  LOCAL_MODULE_ABI,
  type LocalModuleSnapshot,
  type LocalModuleBuild,
  type LocalModuleCompiledEntry,
  type LocalModuleEntry,
  type LocalModuleGraph,
  type LocalModuleImport
} from '../../shared/local-modules/artifacts'
import { LOCAL_MODULE_LIFECYCLE_EXPORT } from '../../shared/local-modules/lifecycle'
import { GraphExportResolver } from './graph-link'
import {
  isSourceImportKey,
  resolveImportKey,
  sourceModuleId,
  type ExportRequest
} from './module-resolution'

const RENDERER = 'src/renderer/src/'
const CHAT = `${RENDERER}components/chat/`
const HOST_ROOTS: Readonly<Partial<Record<string, true>>> = {
  [`${RENDERER}main.tsx`]: true,
  [`${RENDERER}popout.tsx`]: true,
  [`${RENDERER}space.tsx`]: true,
  [`${RENDERER}web/main.tsx`]: true,
  [`${RENDERER}store/index.ts`]: true
}

export type LocalModuleGraphPlan = {
  modules: LocalModuleBuild['modules']
  impacted: string[]
  chatOverride: boolean
  bindingIdsByModule: ReadonlyMap<string, ReadonlySet<string>>
  /** Only roots admitted by checkTarget for an approved boot can enter the artifact store. */
  bootRoots?: ReadonlyMap<string, string>
  /** Approved by an activation plan: modules whose component identity may reset. */
  remount?: string[]
  /** Approved by an activation plan: entries that boot this revision's protected overlays. */
  boot?: LocalModuleSnapshot['boot']
}

export type GraphPlanOptions = {
  /** Bindings whose protected overlays were approved for a guarded window boot. */
  bootBindings?: ReadonlySet<string>
  /** Protected overlays already approved for a boot, by module ID and digest; new bytes need a new plan. */
  bootApproved?: ReadonlyMap<string, string>
}

export class GraphPlanError extends Error {
  constructor(
    message: string,
    readonly moduleId?: string,
    readonly importChain?: string[],
    readonly dependentBindingIds: readonly string[] = []
  ) {
    super(message)
    this.name = 'GraphPlanError'
  }
}

type Incoming = { importer: string; edge: LocalModuleImport }
type ReverseImports = Map<string, Incoming[]>
type Overlay = { bindingId: string; entry: LocalModuleCompiledEntry }
type InstalledIndex = {
  entry: (id: string) => LocalModuleEntry | undefined
  members: (key: string) => ReadonlySet<string> | undefined
  reverse: ReverseImports
  variants: Map<string, string[]>
}

const installedIndexes = new WeakMap<LocalModuleGraph, InstalledIndex>()

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key)
  if (existing) {
    existing.push(value)
  } else {
    map.set(key, [value])
  }
}

function indexImports(reverse: ReverseImports, entry: LocalModuleEntry): void {
  for (const edge of entry.imports) {
    if (isSourceImportKey(edge.key)) {
      append(reverse, edge.key, { importer: entry.id, edge })
    }
  }
}

function indexInstalled(graph: LocalModuleGraph): InstalledIndex {
  const existing = installedIndexes.get(graph)
  if (existing) {
    return existing
  }
  if (graph.abi !== LOCAL_MODULE_ABI) {
    throw new GraphPlanError('Installed local module graph ABI is incompatible; update the host.')
  }
  const entry = (id: string): LocalModuleEntry | undefined =>
    Object.hasOwn(graph.modules, id) ? graph.modules[id] : undefined
  const reverse: ReverseImports = new Map()
  const variants = new Map<string, string[]>()
  for (const id in graph.modules) {
    const module = entry(id)
    if (module) {
      // Native ESM in the companion has already resolved these edges; only edited edges relink.
      indexImports(reverse, module)
      const source = sourceModuleId(id)
      if (source !== id) {
        append(variants, source, id)
      }
    }
  }
  const packageMembers = new Map<string, ReadonlySet<string>>()
  const members = (key: string): ReadonlySet<string> | undefined => {
    if (!Object.hasOwn(graph.packages, key)) {
      return undefined
    }
    let names = packageMembers.get(key)
    if (!names) {
      names = new Set(graph.packages[key])
      packageMembers.set(key, names)
    }
    return names
  }
  const index = { entry, members, reverse, variants }
  installedIndexes.set(graph, index)
  return index
}

class ProposedGraph {
  private readonly reverse: ReverseImports = new Map()

  constructor(
    readonly installed: InstalledIndex,
    readonly overlays: ReadonlyMap<string, Overlay> = new Map()
  ) {}

  entry = (id: string): LocalModuleEntry | undefined =>
    this.overlays.get(id)?.entry ?? this.installed.entry(id)

  index(entry: LocalModuleCompiledEntry): void {
    indexImports(this.reverse, entry)
  }

  *importers(id: string): Iterable<Incoming> {
    for (const incoming of this.installed.reverse.get(id) ?? []) {
      if (!this.overlays.has(incoming.importer)) {
        yield incoming
      }
    }
    yield* this.reverse.get(id) ?? []
  }
}

export function protectedRoot({ id, kind }: LocalModuleEntry): boolean {
  const source = sourceModuleId(id)
  return (
    kind === 'root' ||
    HOST_ROOTS[source] === true ||
    (source.startsWith('src/main/') && kind !== 'worker') ||
    /[?&](?:worker|sharedworker)(?:[&=]|$)/.test(id)
  )
}

function checkTarget(
  entry: LocalModuleCompiledEntry,
  installed: LocalModuleEntry | undefined,
  boot: boolean
): void {
  const { id, kind } = entry
  if (boot && moduleBootable(entry, installed)) {
    return
  }
  if (protectedRoot(entry) || (installed && protectedRoot(installed))) {
    throw new GraphPlanError(`${id} is a protected module and requires a host reload.`, id, [id])
  }
  const installedKind = installed?.kind
  const changedKind =
    installedKind !== undefined &&
    kind !== installedKind &&
    !(installedKind === 'helper' && kind === 'component')
  if (changedKind || (kind === 'stateful' && installedKind !== 'stateful')) {
    throw new GraphPlanError(
      `${id} changes the installed target ABI (${installedKind ?? 'unregistered'} → ${kind}); use a compatible implementation or reload the host.`,
      id,
      [id]
    )
  }
  if (kind === 'stateful' && !entry.exports.includes(LOCAL_MODULE_LIFECYCLE_EXPORT)) {
    throw new GraphPlanError(
      `${id} is missing the ${LOCAL_MODULE_LIFECYCLE_EXPORT} export required by its installed state owner.`,
      id,
      [id]
    )
  }
  if (
    kind === 'worker' &&
    (installedKind !== 'worker' ||
      entry.imports.length !== 0 ||
      entry.exports.length !== 1 ||
      entry.exports[0] !== 'run' ||
      entry.style !== undefined ||
      (entry.requires?.length ?? 0) !== 0)
  ) {
    throw new GraphPlanError(
      `${id} does not match the installed worker ABI: an installed, standalone worker exporting run is required.`,
      id,
      [id]
    )
  }
}

/** Renderer roots that a fresh window boot can evaluate; main, preload and workers never can. */
function moduleBootable(entry: LocalModuleEntry, installed: LocalModuleEntry | undefined): boolean {
  const source = sourceModuleId(entry.id)
  return (
    source.startsWith(RENDERER) &&
    !source.startsWith(`${RENDERER}web/`) &&
    entry.kind !== 'worker' &&
    installed?.kind !== 'worker' &&
    !/[?&](?:worker|sharedworker)(?:[&=]|$)/.test(entry.id)
  )
}

function collectOverlays(
  installed: InstalledIndex,
  builds: ReadonlyMap<string, LocalModuleBuild>
): Map<string, Overlay> {
  const claims = new Map<string, string>()
  const overlays = new Map<string, Overlay>()
  for (const [bindingId, build] of builds) {
    for (const entry of build.modules) {
      const source = sourceModuleId(entry.id)
      const claimedBy = claims.get(source)
      if (claimedBy !== undefined && claimedBy !== bindingId) {
        throw new GraphPlanError(
          `${source} is claimed by both ${claimedBy} and ${bindingId}; detach or explicitly replace one binding.`,
          source,
          [source]
        )
      }
      claims.set(source, bindingId)
      const variant = installed.variants.get(entry.id)?.[0]
      const baseline = installed.entry(entry.id) ?? (variant ? installed.entry(variant) : undefined)
      if (baseline?.digest === entry.digest) {
        continue
      }
      overlays.set(entry.id, { entry, bindingId })
    }
  }
  return overlays
}

function resolveOverlays(
  graph: ProposedGraph,
  overlays: ReadonlyMap<string, Overlay>,
  bootBindings: ReadonlySet<string>,
  bootApproved: ReadonlyMap<string, string>
): LocalModuleBuild['modules'] {
  const modules: LocalModuleBuild['modules'] = []
  const hasModule = (id: string): boolean => graph.entry(id) !== undefined
  for (const overlay of overlays.values()) {
    const { entry, bindingId } = overlay
    const boot = bootBindings.has(bindingId) || bootApproved.get(entry.id) === entry.digest
    checkTarget(entry, graph.installed.entry(entry.id), boot)
    const variant = graph.installed.variants.get(entry.id)?.[0]
    if (variant && !boot) {
      throw new GraphPlanError(
        `${entry.id} has an installed loader variant ${variant} and requires a host reload.`,
        entry.id,
        [variant, entry.id]
      )
    }
    let imports: LocalModuleImport[] | undefined
    for (const [index, edge] of entry.imports.entries()) {
      const key = resolveImportKey(edge, hasModule)
      if (key === undefined) {
        throw new GraphPlanError(
          `${entry.id} imports unsupported selector ${JSON.stringify(edge.spec)}.`,
          entry.id,
          [entry.id, edge.key],
          [bindingId]
        )
      }
      if (key !== edge.key) {
        imports ??= entry.imports.slice(0, index)
        imports.push({ ...edge, key })
      } else if (imports) {
        imports.push(edge)
      }
    }
    if (imports) {
      overlay.entry = { ...entry, imports }
    }
    graph.index(overlay.entry)
    modules.push(overlay.entry)
  }
  return modules
}

type LinkPath = { id: string; dependency?: LinkPath }

function importChain(path: LinkPath): string[] {
  const chain: string[] = []
  for (let node: LinkPath | undefined = path; node; node = node.dependency) {
    chain.push(node.id)
  }
  return chain
}

function describeOrigin({ key, name }: ExportRequest): string {
  return name === null ? `${key} namespace` : `${key}:${JSON.stringify(name)}`
}

function checkLink(
  graph: ProposedGraph,
  resolver: GraphExportResolver,
  importer: string,
  edge: LocalModuleImport
): void {
  const { key, spec, lazy } = edge
  const target = graph.entry(key)
  const kind = lazy ? 'lazy import' : edge.reexport ? 're-export' : 'import'
  const context = `${importer}: ${kind} ${JSON.stringify(spec)} → ${key}`
  const owner = graph.overlays.get(importer)?.bindingId
  if (!target && (isSourceImportKey(key) || !graph.installed.members(key))) {
    const action = isSourceImportKey(key)
      ? 'Select the missing module or use a host version that contains it.'
      : 'Use a host version that provides this exact package selector.'
    throw new GraphPlanError(
      `${context} is unavailable. ${action}`,
      importer,
      [importer, key],
      owner === undefined ? [] : [owner]
    )
  }
  if (target?.kind === 'worker') {
    throw new GraphPlanError(
      `${context} crosses the renderer/worker target ABI; use the installed IPC route.`,
      importer,
      [importer, key],
      owner === undefined ? [] : [owner]
    )
  }
  if (target && graph.entry(importer)?.kind === 'style') {
    const expected = edge.names.length === 0 ? 'style' : 'asset'
    if (target.kind !== expected) {
      throw new GraphPlanError(
        `${context} requires ${expected === 'asset' ? 'an asset' : 'a stylesheet'} target, not ${target.kind}.`,
        importer,
        [importer, key],
        owner === undefined ? [] : [owner]
      )
    }
  }
  for (const name of edge.names) {
    if (name === '*') {
      continue
    }
    const request = { key, name }
    const resolved = resolver.live.find(request)
    if (resolved && !('ambiguous' in resolved)) {
      continue
    }
    const chain = [importer, key]
    const installedNeedsName = graph.installed
      .entry(importer)
      ?.imports.some((base) => base.key === key && base.names.includes(name))
    const dependent =
      owner !== undefined && !installedNeedsName
        ? owner
        : resolver.traceExportChange(request, resolved !== undefined, chain)
    const problem = resolved
      ? `has ambiguous runtime export ${JSON.stringify(name)} from ${describeOrigin(resolved.ambiguous[0])} and ${describeOrigin(resolved.ambiguous[1])}`
      : `does not provide runtime export ${JSON.stringify(name)}`
    const trace = chain.length > 2 ? ` through ${chain.join(' → ')}` : ''
    throw new GraphPlanError(
      `${context} ${problem}${trace}. Select a compatible module or use a host version that provides the export.`,
      importer,
      chain,
      dependent === undefined ? [] : [dependent]
    )
  }
}

function validateLinks(graph: ProposedGraph, modules: LocalModuleBuild['modules']): void {
  const resolver = new GraphExportResolver(graph)
  const providers = new Set<string>()
  for (const module of modules) {
    providers.add(module.id)
    for (const edge of module.imports) {
      checkLink(graph, resolver, module.id, edge)
    }
  }
  for (const id of providers) {
    for (const { importer, edge } of graph.importers(id)) {
      if (!graph.overlays.has(importer)) {
        checkLink(graph, resolver, importer, edge)
      }
      if (edge.reexport) {
        providers.add(importer)
      }
    }
  }
}

function traceImpact(
  graph: ProposedGraph,
  roots: Iterable<string>,
  record: (id: string) => void,
  bindingId?: string
): void {
  const queue: LinkPath[] = []
  const visited = new Set<string>()
  const visit = (id: string, dependency?: LinkPath): void => {
    if (!visited.has(id)) {
      visited.add(id)
      queue.push({ id, dependency })
      record(id)
    }
  }
  for (const id of roots) {
    visit(id)
  }
  for (const path of queue) {
    const entry = graph.installed.entry(path.id) ?? graph.entry(path.id)
    if (!entry) {
      continue
    }
    if (protectedRoot(entry)) {
      if (bindingId !== undefined) {
        const chain = importChain(path)
        throw new GraphPlanError(
          `Changing ${chain.at(-1)} reaches protected initialization in ${path.id} and requires a host reload: ${chain.join(' → ')}.`,
          path.id,
          chain,
          [bindingId]
        )
      }
      continue
    }
    if (entry.kind === 'component' || entry.kind === 'stateful' || entry.kind === 'worker') {
      continue
    }
    for (const { importer, edge } of graph.importers(path.id)) {
      if (edge.lazy || entry.kind === 'style') {
        record(importer)
      } else {
        visit(importer, path)
      }
    }
  }
}

export function previewImpact(graph: LocalModuleGraph, ids: string[]): string[] {
  const installed = indexInstalled(graph)
  const roots = new Set(ids)
  for (const id of ids) {
    for (const variant of installed.variants.get(id) ?? []) {
      roots.add(variant)
    }
  }
  const impacted = new Set<string>()
  traceImpact(new ProposedGraph(installed), roots, (id) => impacted.add(id))
  return Array.from(impacted).sort()
}

export function planGraph(
  graph: LocalModuleGraph,
  builds: ReadonlyMap<string, LocalModuleBuild>,
  { bootBindings = new Set(), bootApproved = new Map() }: GraphPlanOptions = {}
): LocalModuleGraphPlan {
  const installed = indexInstalled(graph)
  const overlays = collectOverlays(installed, builds)
  const proposed = new ProposedGraph(installed, overlays)
  const modules = resolveOverlays(proposed, overlays, bootBindings, bootApproved)
  validateLinks(proposed, modules)
  const byBinding = new Map<string, string[]>()
  let bootRoots: Map<string, string> | undefined
  for (const [id, { bindingId, entry }] of overlays) {
    append(byBinding, bindingId, id)
    if (entry.kind === 'root') {
      bootRoots ??= new Map()
      bootRoots.set(id, entry.digest)
    }
  }
  const bindingIdsByModule = new Map<string, Set<string>>()
  const approved = (id: string): boolean => {
    const digest = bootApproved.get(id)
    return digest !== undefined && digest === overlays.get(id)?.entry.digest
  }
  for (const [bindingId, ids] of byBinding) {
    const record = (id: string): void => {
      const owners = bindingIdsByModule.get(id)
      if (owners) {
        owners.add(bindingId)
      } else {
        bindingIdsByModule.set(id, new Set([bindingId]))
      }
    }
    const guarded = bootBindings.has(bindingId) ? undefined : bindingId
    // separate walks, so a root an approved overlay reaches is still checked for unapproved bytes
    traceImpact(
      proposed,
      ids.filter((id) => !approved(id)),
      record,
      guarded
    )
    // approved bytes already booted every window that evaluates the roots they reach
    traceImpact(proposed, ids.filter(approved), record)
  }
  const impacted = Array.from(bindingIdsByModule.keys()).sort()
  return {
    modules,
    impacted,
    chatOverride: impacted.some((id) => id.startsWith(CHAT)),
    ...(bootRoots && { bootRoots }),
    bindingIdsByModule
  }
}
