import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import evaluations from '../../plugins/evaluations/src/worker'
import { LoopBudgetStore } from '../../src/main/fork-loops/loop-budget-store'
import { adaptiveLoop, scriptTurns } from '../../src/main/fork-loops/loop-budget.test-support'
import type { LoopDatabase } from '../../src/main/fork-loops/loop-database'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS
} from '../../src/main/fork-loops/loop-driver.test-support'
import { LoopHistory } from '../../src/main/fork-loops/loop-history'
import { LoopService } from '../../src/main/fork-loops/loop-service'

const PROJECT = 'folder:notes'
const HOUR = 3_600_000
const { contributes } = z
  .object({ contributes: z.object({ commands: z.array(z.object({ id: z.string() })) }) })
  .parse(JSON.parse(readFileSync('plugins/evaluations/quirky-plugin.json', 'utf8')))

const listing = z.object({
  history: z.object({
    problem: z.string().nullable(),
    gaps: z.array(z.object({ from: z.number(), to: z.number() }))
  }),
  loops: z.array(z.looseObject({ loopId: z.string() }))
})

let profile: string

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-08-01T12:00:00.000Z') })
  profile = mkdtempSync(join(tmpdir(), 'evaluations-loop-restart-'))
})
afterEach(() => {
  evaluations.dispose?.()
  closeHarnessDatabases()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(profile, { recursive: true, force: true })
})

const owns = (): boolean => true

/** The plugin as the host starts it when it is turned on. */
async function turnOn(database: LoopDatabase) {
  const history = new LoopHistory(database, new LoopBudgetStore(database))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands need only these host capabilities.
  const context = {
    invocation: { subject: 'owner', projectKeys: [PROJECT], kind: 'desktop' },
    profile: { directory: async () => ({ path: profile, generation: 'current' }) },
    projects: { catalog: async () => ({ approved: [PROJECT], projects: [], folders: [] }) },
    secrets: { get: async () => ({ value: null }), set: async () => ({ ok: true }) },
    requests: { send: async () => ({ available: false, reason: 'not_installed' }) },
    loopHistory: {
      list: async (query: { projectKey: string; cursor?: string; limit?: number }) =>
        history.list({ limit: 25, ...query }, owns),
      read: async (query: { projectKey: string; id: string }) => history.read(query, owns)
    }
  } as unknown as Context
  const invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    ['pullRequest.observed']
  )
  const act = (input: object) => invoke('loops.act', context, { projectKey: PROJECT, ...input })
  await act({ action: 'read-now' })
  return {
    act,
    list: async () =>
      listing.parse(await invoke('loops.read', context, { projectKey: PROJECT, view: 'list' })),
    open: (loopId: string) =>
      invoke('loops.read', context, { projectKey: PROJECT, view: 'loop', loopId })
  }
}

it('has the whole loop once after the plugin was off while it ran, across a restart', async () => {
  const options = {
    paid: true,
    config: adaptiveLoop({ caps: { maxIterations: 4 }, askBeforeNext: true }),
    tree: () => 'same'
  }
  const first = createHarness({ ...options, checks: [FAIL, FAIL] })
  scriptTurns(first, [{ ms: 500, costUsd: 0.3 }])
  await first.run()
  const before = await turnOn(first.database)
  const [seen] = (await before.list()).loops
  expect(seen).toMatchObject({ state: 'open', ended: null })
  await before.act({ action: 'link', loopId: seen.loopId, issue: 'SHOP-1', note: 'Its work.' })

  evaluations.dispose?.()
  const from = Date.now()
  const next = createHarness({ ...options, database: first.database, checks: [PASS] })
  next.state.clock = first.state.clock
  // the agent reports what its session has cost so far
  scriptTurns(next, [{ ms: 700, costUsd: 0.4 }])
  const service = new LoopService({
    store: next.store,
    runtime: next.runtime,
    driverDeps: next.deps,
    notify: vi.fn(),
    now: () => next.state.clock
  })
  service.start()
  await service.resume('loop-1')
  await vi.waitFor(() => expect(next.row().state).toBe('completed'))

  const to = from + 3 * HOUR
  vi.setSystemTime(to)
  const after = await turnOn(next.database)
  const { loops, history } = await after.list()
  expect(loops).toMatchObject([{ loopId: seen.loopId, state: 'ended', ended: 'verified' }])
  expect(history).toEqual({ problem: null, gaps: [{ from, to }] })
  expect(await after.open(seen.loopId)).toMatchObject({
    issueKey: 'manual:SHOP-1',
    details: {
      iterations: 2,
      attempts: { unchanged: 1, advanced: 1 },
      total: { cost: { micros: 400_000 } }
    }
  })
})
