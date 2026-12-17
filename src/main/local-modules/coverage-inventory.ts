import { z } from 'zod'
import {
  activationRank,
  LocalModuleActivationActionSchema,
  type LocalModuleActivationAction,
  type LocalModuleTarget,
  type LocalModuleWindowEntry
} from '../../shared/local-modules/activation-plan'
import type { LocalModuleGraph } from '../../shared/local-modules/artifacts'
import { explainModule } from './activation-planner'
import { sourceModuleId } from './module-resolution'

/** Window entry points that legitimately run at startup, so they need no exception to be roots. */
export const COVERAGE_ENTRY_POINTS: readonly string[] = [
  'src/renderer/src/main.tsx',
  'src/renderer/src/popout.tsx',
  'src/renderer/src/space.tsx',
  'src/renderer/src/web/main.tsx'
]

/** Sources whose disappearance between two inventories means a route was lost. */
const LOST_ROUTE_KINDS: readonly CoverageSourceKind[] = [
  'ipc-route',
  'worker-entry',
  'worker-site',
  'store-slice'
]

export const CoverageExceptionSchema = z
  .strictObject({
    id: z.string().min(1).optional(),
    glob: z.string().min(1).optional(),
    route: LocalModuleActivationActionSchema,
    justification: z.string().min(20)
  })
  .refine(({ id, glob }) => (id === undefined) !== (glob === undefined), {
    message: 'An exception names exactly one of id or glob'
  })
export type CoverageException = z.infer<typeof CoverageExceptionSchema>

export const CoverageExceptionsFileSchema = z.strictObject({
  exceptions: z.array(CoverageExceptionSchema)
})

export type CoverageSourceKind =
  | 'store-slice'
  | 'ipc-route'
  | 'worker-entry'
  | 'worker-site'
  | 'web-entry'
  | 'mobile'
  | 'cli'
  | 'native'

export type CoverageSourceItem = { kind: CoverageSourceKind; id: string; file: string }
export type CoverageExclusion = 'generated' | 'declaration' | 'fixture' | 'test'
export type CoverageSources = {
  items: CoverageSourceItem[]
  exclusions: Record<CoverageExclusion, number>
}
export type CoverageSourceFile = { path: string; read: () => string }

export type CoverageModule = {
  id: string
  kind: string
  target: LocalModuleTarget
  route: LocalModuleActivationAction
  windows: LocalModuleWindowEntry[]
  chain: string[]
  reason?: string
  line?: number
}

export type CoverageRoot = {
  id: string
  route: LocalModuleActivationAction
  entryPoint: boolean
  exception: string | null
}

export type CoverageInventory = {
  version: 1
  totals: { modules: number; byKind: Record<string, number> }
  routes: {
    byRoute: Record<string, number>
    byKind: Record<string, Record<string, number>>
  }
  /** Non-root modules that only reload because an importer chain reaches a root. */
  indirectlyBlocked: { count: number; ids: string[] }
  roots: CoverageRoot[]
  protectedTsx: { id: string; route: LocalModuleActivationAction; reason: string; line?: number }[]
  modules: CoverageModule[]
  sources: {
    items: (CoverageSourceItem & { route: LocalModuleActivationAction })[]
    byKind: Record<string, number>
    byRoute: Record<string, number>
  }
  exclusions: Record<CoverageExclusion, number>
}

export type CoverageFinding = {
  rule: 'unexplained-root' | 'live-label-mismatch' | 'lost-route' | 'stale-exception'
  id: string
  message: string
}
export type CoverageGateResult = { failures: CoverageFinding[]; warnings: CoverageFinding[] }

function sortedRecord<T>(entries: Iterable<[string, T]>): Record<string, T> {
  return Object.fromEntries([...entries].sort(([left], [right]) => compare(left, right)))
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function tally(keys: Iterable<string>): Record<string, number> {
  const counts = new Map<string, number>()
  for (const key of keys) {
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return sortedRecord(counts)
}

function globPattern(glob: string): RegExp {
  let pattern = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob.charAt(index)
    if (glob.startsWith('**/', index)) {
      pattern += '(?:.*/)?'
      index += 2
    } else if (glob.startsWith('**', index)) {
      pattern += '.*'
      index += 1
    } else if (char === '*') {
      pattern += '[^/]*'
    } else if (char === '?') {
      pattern += '[^/]'
    } else {
      pattern += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${pattern}$`)
}

/** The exception covering `id`; an exact id entry wins over any glob, then file order decides. */
export function matchException(
  exceptions: readonly CoverageException[],
  id: string
): CoverageException | undefined {
  const exact = exceptions.find((exception) => exception.id === id)
  return (
    exact ??
    exceptions.find(
      (exception) => exception.glob !== undefined && globPattern(exception.glob).test(id)
    )
  )
}

function exceptionLabel(exception: CoverageException): string {
  return exception.id ?? `glob:${exception.glob}`
}

function excludedAs(path: string): CoverageExclusion | undefined {
  if (/\.d\.[cm]?ts$/.test(path)) {
    return 'declaration'
  }
  if (/(?:^|\/)(?:out|dist|build|node_modules|Pods|\.build|generated)\/|\.generated\./.test(path)) {
    return 'generated'
  }
  if (/(?:^|\/)(?:__fixtures__|fixtures|__mocks__)\//.test(path)) {
    return 'fixture'
  }
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:__tests__|tests)\//.test(path)) {
    return 'test'
  }
  return undefined
}

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/
const NATIVE_FILE = /\.(?:swift|rs|mm?|c|cc|cpp|h|kt|java)$/
const IPC_REGISTRATION =
  /\bipcMain\s*\.\s*(?:handle|handleOnce|on|once)\(\s*((?:'[^']*'|"[^"]*"|`[^`]*`|[A-Za-z_$][\w$.]*))\s*[,)]/g
const WORKER_SITE = /\bnew\s+(?:Shared)?Worker\s*\(/

/** Channel expressions an `ipcMain` registration names: string literals unquoted, constants as written. */
export function extractIpcChannels(source: string): string[] {
  const channels = new Set<string>()
  for (const match of source.matchAll(IPC_REGISTRATION)) {
    const expression = match[1] ?? ''
    channels.add(/^['"`]/.test(expression) ? expression.slice(1, -1) : expression)
  }
  return [...channels].sort(compare)
}

function nativeTarget(path: string): string | undefined {
  const parts = path.split('/')
  if (parts[0] === 'native' && parts.length > 2) {
    return `native/${parts[1]}`
  }
  if (
    parts[0] === 'mobile' &&
    (parts[1] === 'modules' || parts[1] === 'packages' || parts[1] === 'plugins') &&
    parts.length > 3
  ) {
    return `mobile/${parts[1]}/${parts[2]}`
  }
  return undefined
}

/**
 * Finds the non-graph surfaces a local edit can touch (store slices, IPC routes, workers, web,
 * mobile, CLI and native targets) from tracked repo files, reporting excluded files separately.
 */
export function collectCoverageSources(files: readonly CoverageSourceFile[]): CoverageSources {
  const exclusions: Record<CoverageExclusion, number> = {
    declaration: 0,
    fixture: 0,
    generated: 0,
    test: 0
  }
  const items = new Map<string, CoverageSourceItem>()
  const add = (kind: CoverageSourceKind, id: string, file: string): void => {
    items.set(`${kind}\0${id}\0${file}`, { kind, id, file })
  }
  for (const { path, read } of files) {
    if (
      !/^(?:src|mobile|native)\//.test(path) ||
      !(SCRIPT_FILE.test(path) || NATIVE_FILE.test(path))
    ) {
      continue
    }
    const excluded = excludedAs(path)
    if (excluded) {
      exclusions[excluded] += 1
      continue
    }
    const target = nativeTarget(path)
    if (target && NATIVE_FILE.test(path)) {
      add('native', target, target)
      continue
    }
    if (!SCRIPT_FILE.test(path)) {
      continue
    }
    if (path.startsWith('src/renderer/src/store/slices/')) {
      add('store-slice', path, path)
    }
    if (path.startsWith('src/renderer/src/web/')) {
      add('web-entry', path, path)
    }
    if (path.startsWith('src/cli/')) {
      add('cli', path, path)
    }
    if (path.startsWith('mobile/app/') || path.startsWith('mobile/src/')) {
      add('mobile', path, path)
    }
    if (/\.worker\.[cm]?[jt]sx?$/.test(path)) {
      add('worker-entry', path, path)
    }
    if (path.startsWith('src/') || path.startsWith('mobile/src/')) {
      const text = read()
      if (WORKER_SITE.test(text)) {
        add('worker-site', path, path)
      }
      if (path.startsWith('src/main/')) {
        for (const channel of extractIpcChannels(text)) {
          add('ipc-route', channel, path)
        }
      }
    }
  }
  return {
    items: [...items.values()].sort(
      (left, right) =>
        compare(left.kind, right.kind) ||
        compare(left.id, right.id) ||
        compare(left.file, right.file)
    ),
    exclusions
  }
}

function sourceRoute(
  graph: LocalModuleGraph,
  item: CoverageSourceItem
): LocalModuleActivationAction {
  if (item.kind !== 'ipc-route' && Object.hasOwn(graph.modules, item.file)) {
    return explainModule(graph, item.file).action
  }
  return 'isolated-build'
}

function isEntryPoint(id: string): boolean {
  return COVERAGE_ENTRY_POINTS.includes(sourceModuleId(id))
}

/**
 * Classifies every graph module by the cheapest route a compatible edit takes, then tallies the
 * non-graph sources. Output is sorted so equal inputs yield byte-identical inventories.
 */
export function buildCoverageInventory({
  graph,
  exceptions,
  sources
}: {
  graph: LocalModuleGraph
  exceptions: readonly CoverageException[]
  sources: CoverageSources
}): CoverageInventory {
  const modules: CoverageModule[] = Object.keys(graph.modules)
    .sort(compare)
    .map((id) => {
      const explained = explainModule(graph, id)
      return {
        id,
        kind: graph.modules[id]?.kind ?? 'unknown',
        target: explained.target,
        route: explained.action,
        windows: explained.windows,
        chain: explained.chain,
        ...(explained.reason === undefined ? {} : { reason: explained.reason }),
        ...(explained.line === undefined ? {} : { line: explained.line })
      }
    })
  const roots = modules
    .filter(({ kind }) => kind === 'root')
    .map(({ id, route }) => {
      const exception = matchException(exceptions, id)
      return {
        id,
        route,
        entryPoint: isEntryPoint(id),
        exception: exception ? exceptionLabel(exception) : null
      }
    })
  const indirect = modules
    .filter(({ kind, route }) => kind !== 'root' && route === 'reload-windows')
    .map(({ id }) => id)
  const byKind = new Map<string, string[]>()
  for (const { kind, route } of modules) {
    byKind.set(kind, [...(byKind.get(kind) ?? []), route])
  }
  const items = sources.items.map((item) => ({ ...item, route: sourceRoute(graph, item) }))
  return {
    version: 1,
    totals: { modules: modules.length, byKind: tally(modules.map(({ kind }) => kind)) },
    routes: {
      byRoute: tally(modules.map(({ route }) => route)),
      byKind: sortedRecord([...byKind].map(([kind, routes]) => [kind, tally(routes)]))
    },
    indirectlyBlocked: { count: indirect.length, ids: indirect },
    roots,
    protectedTsx: modules
      .filter(({ kind, id }) => kind === 'root' && sourceModuleId(id).endsWith('.tsx'))
      .map(({ id, route, reason, line }) => ({
        id,
        route,
        reason: reason ?? matchException(exceptions, id)?.justification ?? 'unrecorded',
        ...(line === undefined ? {} : { line })
      })),
    modules,
    sources: {
      items,
      byKind: tally(items.map(({ kind }) => kind)),
      byRoute: tally(items.map(({ route }) => route))
    },
    exclusions: sources.exclusions
  }
}

function lostRouteKey({ kind, id }: { kind: string; id: string }): string {
  return `${kind}:${id}`
}

/**
 * Fails when a new root has no exception, an exception labels a module live that only works after
 * a reload, or a route present in the previous inventory is gone. Exceptions matching no root warn.
 */
export function evaluateCoverageGate({
  inventory,
  exceptions,
  previous
}: {
  inventory: CoverageInventory
  exceptions: readonly CoverageException[]
  previous?: CoverageInventory
}): CoverageGateResult {
  const failures: CoverageFinding[] = []
  const warnings: CoverageFinding[] = []
  const matched = new Set<string>()
  for (const root of inventory.roots) {
    const exception = matchException(exceptions, root.id)
    if (exception) {
      matched.add(exceptionLabel(exception))
    }
    if (!exception && !root.entryPoint) {
      failures.push({
        rule: 'unexplained-root',
        id: root.id,
        message: `${root.id} is a protected root with no entry point or exception; keep it live-capable or add a justified exception.`
      })
    } else if (
      exception &&
      (exception.route === 'refresh' || exception.route === 'remount') &&
      activationRank(root.route) > activationRank(exception.route)
    ) {
      failures.push({
        rule: 'live-label-mismatch',
        id: root.id,
        message: `${root.id} is labeled ${exception.route} but its computed route is ${root.route}.`
      })
    }
  }
  for (const exception of exceptions) {
    if (!matched.has(exceptionLabel(exception))) {
      warnings.push({
        rule: 'stale-exception',
        id: exceptionLabel(exception),
        message: `${exceptionLabel(exception)} matches no protected root; remove it.`
      })
    }
  }
  if (previous) {
    const current = new Set(inventory.sources.items.map(lostRouteKey))
    for (const item of previous.sources.items) {
      if (LOST_ROUTE_KINDS.includes(item.kind) && !current.has(lostRouteKey(item))) {
        failures.push({
          rule: 'lost-route',
          id: lostRouteKey(item),
          message: `${item.kind} ${item.id} (${item.file}) was in the previous inventory and is gone.`
        })
      }
    }
  }
  const order = (finding: CoverageFinding): string => `${finding.rule}\0${finding.id}`
  const sort = (list: CoverageFinding[]): CoverageFinding[] =>
    list.sort((left, right) => compare(order(left), order(right)))
  return { failures: sort(failures), warnings: sort(warnings) }
}
