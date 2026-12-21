import { describe, expect, it } from 'vitest'
import {
  LOCAL_MODULE_ABI,
  type LocalModuleEntry,
  type LocalModuleGraph,
  type LocalModuleImport
} from '../../shared/local-modules/artifacts'
import {
  buildCoverageInventory,
  collectCoverageSources,
  evaluateCoverageGate,
  extractIpcChannels,
  matchException,
  type CoverageException,
  type CoverageSources
} from './coverage-inventory'

const SRC = 'src/renderer/src/'
const DIGEST = 'a'.repeat(64)

function entry(id: string, metadata: Partial<LocalModuleEntry> = {}): LocalModuleEntry {
  return { id, digest: DIGEST, kind: 'helper', imports: [], exports: [], ...metadata }
}

function importOf(key: string): LocalModuleImport {
  return { spec: key, key, names: [] }
}

function graphOf(...entries: LocalModuleEntry[]): LocalModuleGraph {
  return {
    abi: LOCAL_MODULE_ABI,
    modules: Object.fromEntries(entries.map((module) => [module.id, module])),
    packages: {}
  }
}

const NO_SOURCES: CoverageSources = {
  items: [],
  exclusions: { declaration: 0, fixture: 0, generated: 0, test: 0 }
}

const rootException = (glob: string, route: CoverageException['route'] = 'reload-windows') => ({
  glob,
  route,
  justification: 'Effectful module initialization at import time.'
})

const roots = graphOf(
  entry(`${SRC}lib/boot-a.ts`, { kind: 'root' }),
  entry(`${SRC}lib/boot-b.ts`, { kind: 'root' }),
  entry(`${SRC}components/Panel.tsx`, {
    kind: 'component',
    imports: [importOf(`${SRC}lib/boot-a.ts`)]
  })
)

describe('coverage gate', () => {
  it('fails a root with no entry point or exception', () => {
    const exceptions = [rootException(`${SRC}lib/boot-a.ts`)]
    const inventory = buildCoverageInventory({ graph: roots, exceptions, sources: NO_SOURCES })
    const { failures } = evaluateCoverageGate({ inventory, exceptions })
    expect(failures.map(({ rule, id }) => [rule, id])).toEqual([
      ['unexplained-root', `${SRC}lib/boot-b.ts`]
    ])
  })

  it('passes roots covered by one grouped exception and by entry points', () => {
    const exceptions = [rootException(`${SRC}lib/**/*.ts`)]
    const graph = graphOf(
      ...Object.values(roots.modules),
      entry(`${SRC}main.tsx`, { kind: 'root' })
    )
    const inventory = buildCoverageInventory({ graph, exceptions, sources: NO_SOURCES })
    expect(evaluateCoverageGate({ inventory, exceptions })).toEqual({ failures: [], warnings: [] })
    expect(inventory.roots.find(({ id }) => id === `${SRC}main.tsx`)?.entryPoint).toBe(true)
  })

  it('fails an exception that labels a reload-only module as live', () => {
    const exceptions = [rootException(`${SRC}lib/*.ts`, 'refresh')]
    const inventory = buildCoverageInventory({ graph: roots, exceptions, sources: NO_SOURCES })
    const { failures } = evaluateCoverageGate({ inventory, exceptions })
    expect(failures.map(({ rule }) => rule)).toEqual(['live-label-mismatch', 'live-label-mismatch'])
  })

  it('warns about an exception that no longer matches a root', () => {
    const exceptions = [rootException(`${SRC}lib/*.ts`), rootException(`${SRC}gone/*.ts`)]
    const inventory = buildCoverageInventory({ graph: roots, exceptions, sources: NO_SOURCES })
    const result = evaluateCoverageGate({ inventory, exceptions })
    expect(result.failures).toEqual([])
    expect(result.warnings.map(({ rule, id }) => [rule, id])).toEqual([
      ['stale-exception', `glob:${SRC}gone/*.ts`]
    ])
  })

  it('fails when an IPC route, worker or slice from the previous inventory is gone', () => {
    const exceptions = [rootException(`${SRC}lib/*.ts`)]
    const inventoryOf = (files: { path: string; read: () => string }[]) =>
      buildCoverageInventory({ graph: roots, exceptions, sources: collectCoverageSources(files) })
    const previous = inventoryOf([
      {
        path: 'src/main/ipc/files.ts',
        read: () => `ipcMain.handle('files:read', () => 1)\nipcMain.on('files:watch', () => 1)`
      },
      { path: `${SRC}store/slices/tabs.ts`, read: () => '' },
      { path: `${SRC}lib/search.worker.ts`, read: () => '' }
    ])
    const inventory = inventoryOf([
      { path: 'src/main/ipc/files.ts', read: () => `ipcMain.handle('files:read', () => 1)` }
    ])
    const { failures } = evaluateCoverageGate({ inventory, exceptions, previous })
    expect(failures.map(({ rule, id }) => [rule, id])).toEqual([
      ['lost-route', 'ipc-route:files:watch'],
      ['lost-route', `store-slice:${SRC}store/slices/tabs.ts`],
      ['lost-route', `worker-entry:${SRC}lib/search.worker.ts`]
    ])
  })

  it('produces identical output regardless of input order', () => {
    const exceptions = [rootException(`${SRC}lib/*.ts`)]
    const forward = buildCoverageInventory({ graph: roots, exceptions, sources: NO_SOURCES })
    const reversed = buildCoverageInventory({
      graph: graphOf(...Object.values(roots.modules).toReversed()),
      exceptions,
      sources: NO_SOURCES
    })
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward))
  })
})

describe('route classification', () => {
  it('counts helpers that only reload because an importer reaches a root separately', () => {
    const graph = graphOf(
      entry(`${SRC}lib/boot.ts`, {
        kind: 'root',
        imports: [importOf(`${SRC}lib/mid.ts`)]
      }),
      entry(`${SRC}lib/mid.ts`),
      entry(`${SRC}lib/free.ts`)
    )
    const inventory = buildCoverageInventory({ graph, exceptions: [], sources: NO_SOURCES })
    expect(inventory.indirectlyBlocked).toEqual({ count: 1, ids: [`${SRC}lib/mid.ts`] })
    expect(inventory.routes.byKind.helper).toEqual({ 'reload-windows': 1, refresh: 1 })
    expect(inventory.routes.byKind.root).toEqual({ 'reload-windows': 1 })
  })

  it('routes main, cli and native sources to an isolated build', () => {
    const sources = collectCoverageSources([
      { path: 'src/main/ipc/files.ts', read: () => `ipcMain.handle(FILE_CHANNELS.read, () => 1)` },
      { path: 'src/cli/run.ts', read: () => '' },
      { path: 'native/socket-owner-macos/Sources/main.swift', read: () => '' }
    ])
    const inventory = buildCoverageInventory({ graph: graphOf(), exceptions: [], sources })
    expect(inventory.sources.items.map(({ kind, id, route }) => [kind, id, route])).toEqual([
      ['cli', 'src/cli/run.ts', 'isolated-build'],
      ['ipc-route', 'FILE_CHANNELS.read', 'isolated-build'],
      ['native', 'native/socket-owner-macos', 'isolated-build']
    ])
  })
})

describe('source scanning', () => {
  it('reports tests, fixtures, declarations and generated files as exclusions', () => {
    const { items, exclusions } = collectCoverageSources([
      { path: 'src/main/a.test.ts', read: () => 'ipcMain.handle("x", f)' },
      { path: 'src/main/__fixtures__/a.ts', read: () => '' },
      { path: 'src/main/types.d.ts', read: () => '' },
      { path: 'src/main/generated/a.ts', read: () => '' },
      { path: 'docs/readme.ts', read: () => '' }
    ])
    expect(items).toEqual([])
    expect(exclusions).toEqual({ declaration: 1, fixture: 1, generated: 1, test: 1 })
  })

  it('reads string and constant IPC channels from multi-line registrations', () => {
    expect(
      extractIpcChannels(`
        ipcMain.handle(
          'b:one',
          () => 1
        )
        args.ipcMain.on(CHANNELS.two, () => 2)
        ipcMain.handleOnce("a:three", () => 3)
      `)
    ).toEqual(['CHANNELS.two', 'a:three', 'b:one'])
  })

  it('prefers an exact id exception over a glob', () => {
    const exceptions: CoverageException[] = [
      rootException('src/**/*.ts'),
      { id: 'src/a.ts', route: 'isolated-build', justification: 'Specific reason for this module.' }
    ]
    expect(matchException(exceptions, 'src/a.ts')?.id).toBe('src/a.ts')
    expect(matchException(exceptions, 'src/deep/b.ts')?.glob).toBe('src/**/*.ts')
    expect(matchException(exceptions, 'src/deep/b.tsx')).toBeUndefined()
  })
})
