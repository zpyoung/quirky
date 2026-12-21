import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { BaseWindow, MessageBoxOptions } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  LocalModuleGraphSchema,
  type LocalModuleGraph
} from '../../../src/shared/local-modules/artifacts'
import {
  mostDisruptive,
  type LocalModuleActivationAction,
  type LocalModuleActivationPlan
} from '../../../src/shared/local-modules/activation-plan'
import { TIMEOUT, expectPackagedEntry } from './local-modules-project'
import { expect } from './quirky-app'

const EXCEPTIONS_FILE = 'config/local-modules-coverage-exceptions.json'
const FORCED_IMPORT_TIMEOUT_MS = 10_000

export type CoverageEntry = 'index' | 'popout' | 'space'

const WINDOW_ENTRY_MODULES: Record<CoverageEntry, string> = {
  index: 'src/renderer/src/main.tsx',
  popout: 'src/renderer/src/popout.tsx',
  space: 'src/renderer/src/space.tsx'
}

const exceptionsFile = z.object({
  exceptions: z.array(z.object({ id: z.string().optional(), route: z.string() }))
})

/** The protected TSX ids the coverage baseline lists individually, read from the checked-in gate. */
export async function readProtectedTsxIds(): Promise<string[]> {
  const parsed = exceptionsFile.parse(
    JSON.parse(await readFile(join(process.cwd(), EXCEPTIONS_FILE), 'utf8'))
  )
  return parsed.exceptions.flatMap(({ id }) => (id?.endsWith('.tsx') ? [id] : []))
}

/**
 * Appends an empty capability list, which changes the module digest without changing its exports,
 * its classification or its behavior (the compiler excludes this export from component analysis).
 */
export function withCoverageChange(id: string, source: string): string {
  if (source.includes('localModuleRequires')) {
    throw new Error(`${id} already declares localModuleRequires`)
  }
  return `${source.endsWith('\n') ? source : `${source}\n`}export const localModuleRequires = []\n`
}

/** Answers the native activation prompt as the user would; it never grants anything the plan did not ask for. */
export async function stubLocalModuleActivationApproval(
  app: ElectronApplication
): Promise<() => Promise<string[]>> {
  const controller = await app.evaluateHandle(({ dialog }) => {
    const original = dialog.showMessageBox
    const plans: string[] = []
    dialog.showMessageBox = (...args: [MessageBoxOptions] | [BaseWindow, MessageBoxOptions]) => {
      const options = args.length === 1 ? args[0] : args[1]
      if (options.title !== 'Apply Local Module Change') {
        return args.length === 1 ? original(args[0]) : original(args[0], args[1])
      }
      if (options.buttons?.[0] !== 'Keep Current' || options.defaultId !== 0) {
        throw new Error('Local module activation approval must default to Keep Current')
      }
      plans.push(options.message)
      return Promise.resolve({ response: 1, checkboxChecked: false })
    }
    return {
      restore() {
        dialog.showMessageBox = original
        return plans
      }
    }
  })
  return async () => {
    try {
      return await controller.evaluate((stub) => stub.restore())
    } finally {
      await controller.dispose()
    }
  }
}

export async function openLocalPopout(app: ElectronApplication, main: Page): Promise<Page> {
  await main.evaluate(() => window.api.settings.set({ experimentalAgentDashboardPopout: true }))
  const [page] = await Promise.all([
    app.waitForEvent('window', { timeout: TIMEOUT }),
    main.evaluate(() => window.api.dashboard.openPopout())
  ])
  await expectPackagedEntry(app, page, 'local-popout.html')
  return page
}

export async function openLocalSpace(app: ElectronApplication, main: Page): Promise<Page> {
  const [page] = await Promise.all([
    app.waitForEvent('window', { timeout: TIMEOUT }),
    main.evaluate(() => {
      const api = window.api.workspaceSpace
      if (!api.openWindow) {
        throw new Error('Expected the workspace space preload to expose openWindow')
      }
      return api.openWindow()
    })
  ])
  await expectPackagedEntry(app, page, 'local-space.html')
  return page
}

/** The route each module lands on; a module in several groups takes the most disruptive one. */
export function routesByModule(
  plan: LocalModuleActivationPlan,
  ids: readonly string[]
): Map<string, LocalModuleActivationAction | undefined> {
  const routes = new Map<string, LocalModuleActivationAction | undefined>()
  for (const id of ids) {
    const actions = plan.groups.filter((group) => group.moduleIds.includes(id))
    routes.set(id, actions.length ? mostDisruptive(actions.map(({ action }) => action)) : undefined)
  }
  return routes
}

export function tallyRoutes(
  routes: ReadonlyMap<string, LocalModuleActivationAction | undefined>
): Record<LocalModuleActivationAction, number> {
  const counts: Record<LocalModuleActivationAction, number> = {
    refresh: 0,
    remount: 0,
    'replace-service': 0,
    'reload-windows': 0,
    'isolated-build': 0,
    blocked: 0
  }
  for (const action of routes.values()) {
    if (action) {
      counts[action]++
    }
  }
  return counts
}

export type WindowDigests = {
  entry: CoverageEntry
  digests: Record<string, string | null>
  errors: Record<string, string>
}

function entryOfUrl(url: string): CoverageEntry | undefined {
  return (['index', 'popout', 'space'] as const).find((entry) =>
    url.endsWith(`/local-${entry}.html`)
  )
}

/**
 * Exercises lazy features only in windows that can reach them. Importing another entry would
 * mount a second application into the same document.
 */
export async function readLoadedDigests(
  app: ElectronApplication,
  ids: readonly string[],
  graph: LocalModuleGraph
): Promise<WindowDigests[]> {
  const results: WindowDigests[] = []
  for (const page of app.windows()) {
    const entry = entryOfUrl(page.url())
    if (!entry) {
      continue
    }
    const reachable = importChains(graph, true, [WINDOW_ENTRY_MODULES[entry]])
    const read = await page.evaluate(
      async ({ ids, timeout }) => {
        const runtime: unknown = Reflect.get(globalThis, '__quirkyLocalModules')
        const usable = (
          value: unknown
        ): value is {
          loadedDigest(id: string): string | undefined
          importInstalled(id: string): Promise<unknown>
        } =>
          typeof value === 'object' &&
          value !== null &&
          'loadedDigest' in value &&
          typeof value.loadedDigest === 'function' &&
          'importInstalled' in value &&
          typeof value.importInstalled === 'function'
        if (!usable(runtime)) {
          throw new Error('The local renderer does not expose loadedDigest')
        }
        const digests: Record<string, string | null> = {}
        const errors: Record<string, string> = {}
        for (const { id, force } of ids) {
          let digest = runtime.loadedDigest(id) ?? null
          if (digest === null && force) {
            try {
              await Promise.race([
                runtime.importInstalled(id),
                new Promise((_resolve, reject) =>
                  setTimeout(() => reject(new Error('forced import timed out')), timeout)
                )
              ])
              digest = runtime.loadedDigest(id) ?? null
            } catch (error) {
              errors[id] = error instanceof Error ? error.message : String(error)
            }
          }
          digests[id] = digest
        }
        return { digests, errors }
      },
      {
        ids: ids.map((id) => ({ id, force: reachable.has(id) })),
        timeout: FORCED_IMPORT_TIMEOUT_MS
      }
    )
    results.push({ entry, ...read })
  }
  return results
}

export type CoverageExercise = {
  sha: string | null
  modules: number
  routes: Record<LocalModuleActivationAction, number>
  appliedRoute: LocalModuleActivationAction
  windows: CoverageEntry[]
  evaluated: number
  notEvaluated: { id: string; reason: string }[]
}

/** Writes the exercise record where the qualification evidence is collected, or the test output. */
export async function writeCoverageExercise(
  exercise: CoverageExercise,
  fallbackDirectory: string
): Promise<string> {
  const directory = process.env.QUIRKY_LAB_REPORT_DIR ?? fallbackDirectory
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'coverage-exercise.json')
  await writeFile(path, `${JSON.stringify(exercise, null, 2)}\n`)
  return path
}

export async function expectWindowsConverged(
  statusOf: () => Promise<{
    revision: number
    windows: { entry?: string; activeRevision?: number; error?: string }[]
  }>,
  entries: readonly CoverageEntry[],
  timeout: number
): Promise<void> {
  await expect
    .poll(
      async () => {
        const { revision, windows } = await statusOf()
        return entries.map((entry) => {
          const window = windows.find((candidate) => candidate.entry === entry)
          return window?.activeRevision === revision && window.error === undefined
        })
      },
      { timeout }
    )
    .toEqual(entries.map(() => true))
}

/** The module graph the packaged app ships, which is what its windows were built from. */
export async function readInstalledGraph(app: ElectronApplication): Promise<LocalModuleGraph> {
  const resources = await app.evaluate(() => process.resourcesPath)
  const path = join(resources, 'app.asar.unpacked', 'out', 'local-modules', 'graph.json')
  return LocalModuleGraphSchema.parse(JSON.parse(await readFile(path, 'utf8')))
}

function importChains(
  graph: LocalModuleGraph,
  includeLazy: boolean,
  roots = Object.values(WINDOW_ENTRY_MODULES)
): Map<string, string[]> {
  const chains = new Map<string, string[]>()
  const queue: string[] = []
  for (const root of roots) {
    if (!Object.hasOwn(graph.modules, root)) {
      throw new Error(`The installed graph has no window entry module ${root}`)
    }
    chains.set(root, [root])
    queue.push(root)
  }
  for (const id of queue) {
    const chain = chains.get(id)
    for (const edge of graph.modules[id]?.imports ?? []) {
      if (
        !chain ||
        (edge.lazy && !includeLazy) ||
        chains.has(edge.key) ||
        !Object.hasOwn(graph.modules, edge.key)
      ) {
        continue
      }
      chains.set(edge.key, [...chain, edge.key])
      queue.push(edge.key)
    }
  }
  return chains
}

/**
 * A module no window evaluated is only acceptable behind a lazy import. Returns one line per module
 * that a window entry imports statically, or that no entry reaches at all, with its import chain
 * and the window error.
 */
export function unexplainedUnevaluated(
  graph: LocalModuleGraph,
  notEvaluated: CoverageExercise['notEvaluated']
): string[] {
  const staticChains = importChains(graph, false)
  const reachable = importChains(graph, true)
  return notEvaluated.flatMap(({ id, reason }) => {
    const chain = staticChains.get(id)
    if (chain) {
      return [`${id} is imported statically through ${chain.join(' -> ')} (${reason})`]
    }
    return reachable.has(id)
      ? []
      : [`${id} is not reachable from any window entry, even through a lazy import (${reason})`]
  })
}
