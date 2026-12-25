import { expect, it } from 'vitest'
import { analyzedFailure, outline } from '../fixtures/analyzed-failure'

const STEPS = `import { api } from 'remote'
export async function work() { await api.work() }
export async function other() { await api.other() }
export async function later() { await api.later() }
export async function fallback() { await api.fallback() }
`

/** What a failed `work()` does to the steps of `run`, for one way of writing it. */
async function failing(run: string, more: Record<string, unknown> = {}) {
  const files = {
    'src/steps.ts': STEPS,
    'src/run.ts': `import { fallback, later, other, work } from './steps'\n${run}\n`
  }
  const { result } = await analyzedFailure(files, {
    start: { path: 'src/run.ts', symbol: 'run' },
    target: { path: 'src/steps.ts', symbol: 'work' },
    fault: 'timeout',
    ...more
  })
  return result
}

it.each([
  [
    'a joined sibling goes on',
    `export async function run() { await Promise.all([other(), work()]); await later() }`,
    ['independent other', 'stopped later']
  ],
  [
    'a settled join takes the failure',
    `export async function run() { await Promise.allSettled([other(), work()]); await later() }`,
    ['independent other', 'recovered later']
  ],
  [
    'a race can end without it',
    `export async function run() { await Promise.race([other(), work()]); await later() }`,
    ['independent other', 'affected later']
  ],
  [
    'a handler that aborts can stop the sibling',
    `export async function run(all: AbortController) {
      try { await Promise.all([other(), work()]) } catch (error) { all.abort(); throw error }
      await later()
    }`,
    ['affected other', 'affected all.abort', 'unreachable later']
  ],
  [
    'a rejection handler takes the failure',
    `export async function run() { await work().then(() => other()).catch(() => fallback()); await later() }`,
    ['stopped other', 'recovered fallback', 'recovered later']
  ],
  [
    'cleanup runs either way',
    `export async function run() { try { await work(); await other() } finally { await fallback() } await later() }`,
    ['stopped other', 'independent fallback', 'stopped later']
  ],
  [
    'a branch of the handler decides',
    `export async function run(retry: boolean) {
      try { await work() } catch (error) { if (!retry) throw error; await fallback() }
      await later()
    }`,
    ['affected fallback', 'affected later']
  ],
  [
    'an earlier exit and another case never meet the failure',
    `export async function run(kind: string) {
      if (kind === 'none') { await other(); return }
      switch (kind) {
        case 'work': try { await work() } catch { break } await fallback(); break
        default: await other()
      }
      await later()
    }`,
    ['unreachable fallback', 'recovered later']
  ],
  [
    'an exit of the loop skips only the rest of its turn',
    `export async function run(ids: string[]) {
      for (const id of ids) { try { await work() } catch { continue } await other() }
      await later()
    }`,
    ['unreachable other', 'affected later']
  ],
  [
    'nobody can say when a promise in a variable is waited for',
    `export async function run() { const pending = work(); await later(); await pending }`,
    ['unknown later']
  ]
])('%s', async (_name, run, steps) => {
  expect(outline(await failing(run)).run).toEqual(steps)
})

it('finds a rejection that a missing await keeps from the catch', async () => {
  const result = await failing(
    `export async function run() { try { return work() } catch { await fallback() } }`
  )
  expect(result.frames).toMatchObject([{ handling: 'returned', result: 'leaves', recoveries: [] }])
  expect(result.unknowns).toMatchObject([{ reason: 'callers_not_found', name: 'run' }])
})

it('crosses the bridge and the channel to the window that waits', async () => {
  const files = {
    'src/main/ipc.ts': `import { ipcMain } from 'electron'
import { readFile } from 'node:fs/promises'
ipcMain.handle('catalog:read', async () => readFile('catalog.json', 'utf8'))
`,
    'src/preload/index.ts': `import { contextBridge, ipcRenderer } from 'electron'
const api = { catalog: { read: () => ipcRenderer.invoke('catalog:read') } }
contextBridge.exposeInMainWorld('api', api)
`,
    'src/renderer/catalog.ts': `export async function load() {
  try {
    return await window.api.catalog.read()
  } catch {
    return []
  }
}
export async function show() {
  const rows = await load()
  document.title = String(rows)
}
`
  }
  const { result } = await analyzedFailure(files, {
    start: { path: 'src/renderer/catalog.ts', symbol: 'show' },
    target: { transport: 'electron-ipc', name: 'catalog:read' },
    fault: 'unavailable'
  })
  expect(
    result.frames.map(({ function: { symbol }, via, result: end }) => [symbol, via?.transport, end])
  ).toEqual([
    ['api.catalog.read', 'electron-ipc', 'leaves'],
    ['load', 'preload-bridge', 'recovered'],
    ['show', undefined, 'recovered']
  ])
  expect(outline(result).show).toEqual(['affected document.title'])
  expect(result.steps.at(-1)?.reason).toBe('fallback_value')
})
