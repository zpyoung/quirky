import { afterEach, expect, it, vi } from 'vitest'
import { BASE_COMMIT } from '../../../plugins/code-intelligence/src/fixtures/compared-sources'
import { indexedAnalyzer } from '../flow-queries/indexed-analyzer.test-fixture'
import { SECTION_BYTES } from '../flow-queries/code-path-section'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'
import { createLoopFlowQueries, type LoopFlowQueries } from './loop-flow-queries'

afterEach(closeHarnessDatabases)

const BASELINE = { 'src/save.ts': 'export function save(id) { if (id) { fetch(id) } }' }
const CANDIDATE = { 'src/save.ts': 'export function save(id) { if (!id) { fetch(id) } }' }
const loop = { worktreeId: 'w1', workspaceKind: 'git' as const }
const { signal } = new AbortController()

async function compared() {
  const analyzer = indexedAnalyzer(CANDIDATE, { base: BASELINE })
  await analyzer.refresh({ tree: 'base', base: BASE_COMMIT })
  await analyzer.refresh()
  return analyzer
}

it('cites what the project tool cites, from the commit the loop started at', async () => {
  const { plugins, call, workspaceId } = await compared()
  const ask = createLoopFlowQueries(() => plugins)
  const first = await ask({ loop, baseline: BASE_COMMIT, signal })
  const tool = await call('cited_summary', {
    question: {
      ask: 'compare_behavior',
      before: { workspaceId, tree: 'base', base: BASE_COMMIT },
      after: { workspaceId },
      requireCurrent: true
    },
    maxBytes: 2800
  })
  expect(first).toContain(String(Reflect.get(Object(Reflect.get(Object(tool), 'value')), 'text')))
  expect(first).toContain('guard_inverted: src/save.ts save')
  expect(Buffer.byteLength(first)).toBeLessThanOrEqual(SECTION_BYTES)

  expect(await ask({ loop, baseline: 'd'.repeat(40), signal })).toContain('baseline_unavailable')
  expect(await ask({ loop, baseline: null, signal })).toContain('no earlier version')
})

it('runs, checks and completes the same with evidence, without a provider and when not asked', async () => {
  const { plugins } = await compared()
  const run = async (flowQueries: boolean, provider: typeof plugins | null) => {
    const query = createLoopFlowQueries(() => provider)
    const ask = vi.fn<LoopFlowQueries>((args) => query({ ...args, loop, baseline: BASE_COMMIT }))
    const h = createHarness({
      checks: [FAIL, PASS],
      ...(flowQueries ? { config: { flowQueries } } : {}),
      flowQueries: ask
    })
    await h.run()
    const { state, iterationsCompleted, pauseReason } = h.row()
    return {
      asked: ask.mock.calls.length,
      sections: await Promise.all(ask.mock.results.map(({ value }) => value)),
      prompts: h.prompts.map(({ prompt }) => prompt),
      decided: {
        state,
        iterationsCompleted,
        pauseReason,
        iterations: h.store
          .listIterations('loop-1')
          .map(({ endReason, check, diff, error }) => ({ endReason, check, diff, error }))
      }
    }
  }
  const usual = await run(false, plugins)
  expect(usual.asked).toBe(0)
  expect(usual.decided).toMatchObject({ state: 'completed', iterationsCompleted: 2 })
  for (const [provider, said] of [
    [plugins, 'guard_inverted'],
    [null, 'not enabled']
  ] as const) {
    const asked = await run(true, provider)
    expect(asked.asked).toBe(2)
    expect(asked.sections[0]).toContain(said)
    expect(asked.decided).toEqual(usual.decided)
    const without = asked.prompts.map((prompt, at) =>
      prompt.replace(`${asked.sections[at]}\n\n`, '')
    )
    expect(without).toEqual(usual.prompts)
    expect(asked.prompts[0]).toContain(said)
  }
})

it('compares with the commit it started from after a checkpoint commit and a restart', async () => {
  const baselines: (string | null)[] = []
  const flowQueries: LoopFlowQueries = async ({ baseline }) => {
    baselines.push(baseline)
    return 'evidence'
  }
  const headAt = (h: ReturnType<typeof createHarness>, headSha: string) =>
    h.tools.snapshotTree.mockResolvedValue({ treeId: 'tree', headSha })
  const h = createHarness({
    config: { flowQueries: true, askBeforeNext: true },
    checks: [FAIL],
    flowQueries
  })
  headAt(h, 'start')
  await h.run()
  expect(h.row()).toMatchObject({ state: 'paused', flowBaseline: 'start' })

  h.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
  const next = createHarness({ database: h.database, checks: [PASS], flowQueries })
  headAt(next, 'checkpoint')
  await next.run()
  expect(next.row()).toMatchObject({ state: 'completed', flowBaseline: 'start' })
  expect(baselines).toEqual(['start', 'start'])
})

it('asks again for a prompt that a dialog held back, from the same commit', async () => {
  const baselines: (string | null)[] = []
  const h = createHarness({
    config: { flowQueries: true },
    flowQueries: async ({ baseline }) => {
      baselines.push(baseline)
      return `evidence ${baselines.length}`
    }
  })
  h.tools.snapshotTree
    .mockResolvedValueOnce({ treeId: 'one', headSha: 'start' })
    .mockResolvedValueOnce({ treeId: 'two', headSha: 'by-hand' })
  h.store.addSteerNote('loop-1', 'prefer small diffs')
  h.runtime.sendTerminalAgentPrompt.mockRejectedValueOnce(new Error('agent_prompt_blocked'))
  await h.run()

  expect(baselines).toEqual(['start', 'start'])
  expect(h.prompts).toHaveLength(1)
  expect(h.prompts[0]?.prompt).toContain('prefer small diffs\n\nevidence 2\n\n')
  expect(h.prompts[0]?.prompt).not.toContain('evidence 1')
  expect(h.notifications.map(({ event }) => event)).toEqual(['needs-you', 'completed'])
})

it('stays out of a recorded decision, which an older build parses strictly', async () => {
  const h = createHarness({
    config: {
      flowQueries: true,
      done: {},
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'complete',
          signals: [
            {
              id: 'tests',
              label: 'Unit tests',
              required: true,
              runWhen: 'every-iteration',
              probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
            }
          ]
        }
      }
    },
    tree: () => 'same',
    flowQueries: async () => 'evidence'
  })
  await h.run()
  expect(h.row()).toMatchObject({ state: 'completed', config: { flowQueries: true } })
  const decisions = h.store.listDecisions('loop-1')
  expect(decisions.length).toBeGreaterThan(0)
  expect(JSON.stringify(decisions)).not.toContain('flowQueries')
})

it('sends nothing when the loop is stopped while it asks', async () => {
  const h = createHarness({
    config: { flowQueries: true },
    flowQueries: async ({ signal: stopping }) => {
      h.driver.requestStop('now')
      expect(stopping.aborted).toBe(true)
      return 'late'
    }
  })
  await h.run()
  expect(h.prompts).toEqual([])
  expect(h.row().state).toBe('stopped')
})

it('gives its evidence to each new worker, whatever the handoff policy withholds', async () => {
  for (const policy of ['handoff', 'evidence-only', 'clean'] as const) {
    let asked = 0
    const h = createHarness({
      checks: [FAIL, PASS],
      config: { flowQueries: true, handoff: { version: 1, policy } },
      flowQueries: async () => `evidence ${(asked += 1)}`
    })
    await h.run()
    expect(h.row().state).toBe('completed')
    expect(h.prompts.map(({ prompt }) => prompt.match(/evidence \d/g))).toEqual([
      ['evidence 1'],
      ['evidence 2']
    ])
  }
})
