import { afterEach, expect, it, vi } from 'vitest'
import { BASE_COMMIT } from '../../../plugins/code-intelligence/src/fixtures/compared-sources'
import { indexedAnalyzer } from '../flow-queries/indexed-analyzer.test-fixture'
import { SECTION_BYTES } from '../flow-queries/code-path-section'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'
import { createLoopFlowQueries, type LoopFlowQueries } from './loop-flow-queries'

afterEach(closeHarnessDatabases)

const BASELINE = { 'src/save.ts': 'export function save(id) { if (id) { fetch(id) } }' }
const CANDIDATE = { 'src/save.ts': 'export function save(id) { if (!id) { fetch(id) } }' }
const loop = { id: 'loop-1', worktreeId: 'w1' }
const git = { kind: 'git' as const }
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
  const first = await ask({ loop, workspace: git, before: { headSha: BASE_COMMIT }, signal })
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

  // A checkpoint commit moves HEAD, but not what the loop is compared with.
  expect(await ask({ loop, workspace: git, before: { headSha: 'd'.repeat(40) }, signal })).toBe(
    first
  )
  const other = { ...loop, id: 'loop-2' }
  const missing = await ask({
    loop: other,
    workspace: git,
    before: { headSha: 'd'.repeat(40) },
    signal
  })
  expect(missing).toContain('baseline_unavailable')
  expect(await ask({ loop: other, workspace: git, before: null, signal })).toContain(
    'no earlier version'
  )
})

it('runs, checks and completes the same with evidence, without a provider and when not asked', async () => {
  const { plugins } = await compared()
  const run = async (flowQueries: boolean, provider: typeof plugins | null) => {
    const query = createLoopFlowQueries(() => provider)
    const ask = vi.fn<LoopFlowQueries>((args) =>
      query({ ...args, loop, before: { headSha: BASE_COMMIT } })
    )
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
