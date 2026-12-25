import { expect, it, vi } from 'vitest'
import { APP_WORKSPACE } from '../../../plugins/code-intelligence/src/fixtures/flow-workspace'
import { BASE_COMMIT } from '../../../plugins/code-intelligence/src/fixtures/compared-sources'
import type { ProviderReader } from '../plugins/plugin-provider-read'
import { sendPluginRequest } from '../plugins/plugin-requests'
import { limitation, readCitedAnswer, type CitedRequest, type FlowQuestion } from './cited-answer'
import { codePathSection, SECTION_BYTES } from './code-path-section'
import { bundledPlugin, indexedAnalyzer } from './indexed-analyzer.test-fixture'

const reader: ProviderReader = { kind: 'desktop', subject: 'test' }
const impact: FlowQuestion = {
  ask: 'change_impact',
  start: { path: 'src/main/plugins/plugin-list.ts', symbol: 'listPlugins' }
}

async function setup() {
  const analyzer = indexedAnalyzer(APP_WORKSPACE)
  await analyzer.refresh()
  const ask = (request: Partial<CitedRequest> = {}) =>
    readCitedAnswer(
      { workspace: { workspaceId: 'w1' }, question: impact, maxBytes: 2000, ...request },
      analyzer.plugins,
      reader
    )
  return { ...analyzer, ask }
}

it('gives a prompt what the project tool cites, however its workspace is named', async () => {
  const { ask, call, workspaceId } = await setup()
  const answer = await ask()
  const tool = await call('cited_summary', {
    question: { ...impact, index: { workspaceId } },
    maxBytes: 2000
  })
  if (!answer.answered) {
    throw new Error(answer.text)
  }
  expect(answer.citations.length).toBeGreaterThan(0)
  expect(tool).toMatchObject({
    ok: true,
    value: { text: answer.text, citations: answer.citations, cursor: answer.cursor }
  })
  expect(await ask({ workspace: { workspaceId } })).toEqual(answer)
  expect(await ask({ workspace: { repoId: 'r1' } })).toEqual(answer)
})

it.each([
  ['the plugin is absent', 'not-enabled', { installed: false }],
  ['the project is not granted', 'not-granted', { granted: ['project:p2'] }],
  ['the owner just withdrew the project', 'not-granted', { stored: [] }],
  ['the workspace is on another host', 'remote', { remote: true }]
])('says so without asking or naming a command when %s', async (_name, reason, change) => {
  const { ask, state, invokeCommand } = await setup()
  Object.assign(state, change)
  const answer = await ask()
  expect(answer).toMatchObject({ answered: false, reason })
  expect(answer.text).not.toMatch(/`|quirky plugin|--|src\//)
  expect(codePathSection('Code paths', [answer])).toBe(`Code paths\n${answer.text}`)
  expect(invokeCommand).not.toHaveBeenCalled()
  expect(await ask({ workspace: { workspaceId: 'w2' } })).toMatchObject({ answered: false })
})

it('gives nothing once the project is withdrawn while the question runs', async () => {
  const { ask, state, invokeCommand } = await setup()
  const answers = invokeCommand.getMockImplementation()!
  invokeCommand.mockImplementationOnce(async (...asked) => {
    const answer = await answers(...asked)
    state.stored = []
    return answer
  })
  expect(await ask()).toEqual(limitation('not-granted'))
})

it('says what is missing instead of building an index', async () => {
  const { plugins, invokeCommand, host } = indexedAnalyzer(APP_WORKSPACE)
  const request = { workspace: { workspaceId: 'w1' }, question: impact, maxBytes: 2000 }
  expect(await readCitedAnswer(request, plugins, reader)).toMatchObject({
    answered: false,
    reason: 'not_indexed',
    text: expect.stringContaining('refresh_index')
  })
  expect(invokeCommand).toHaveBeenCalledTimes(1)
  expect(host.state.opened).toBe(0)
})

it('compares a folder with the texts someone indexed before, or says there are none', async () => {
  const before = 'export function save(id) { if (id) { fetch(id) } }'
  const { plugins, refresh, workspaceId } = indexedAnalyzer(
    { 'a.ts': before.replace('if (id)', 'if (!id)') },
    { kind: 'folder' }
  )
  const question: FlowQuestion = { ask: 'compare_behavior', baseline: 'saved-index' }
  const ask = () =>
    readCitedAnswer({ workspace: { workspaceId }, question, maxBytes: 2000 }, plugins, reader)
  await refresh()
  expect(await ask()).toMatchObject({ answered: false, reason: 'no_baseline' })
  await refresh({ overlays: [{ relativePath: 'a.ts', version: '1', content: before }] })
  expect(await ask()).toMatchObject({
    answered: true,
    text: expect.stringContaining('guard_inverted: a.ts save'),
    citations: [{ side: 'before' }, { side: 'after' }]
  })
})

it('refuses to compare with a candidate that is newer than its index', async () => {
  const files = { 'a.ts': 'export function save(id) { if (!id) { fetch(id) } }' }
  const { plugins, refresh, host, workspaceId } = indexedAnalyzer(files, {
    base: { 'a.ts': 'export function save(id) { if (id) { fetch(id) } }' }
  })
  await refresh({ tree: 'base', base: BASE_COMMIT })
  await refresh()
  const question: FlowQuestion = { ask: 'compare_behavior', baseline: { commit: BASE_COMMIT } }
  const ask = () =>
    readCitedAnswer({ workspace: { workspaceId }, question, maxBytes: 2000 }, plugins, reader)
  expect(await ask()).toMatchObject({ answered: true, total: 1 })
  host.state.disk.set('a.ts', 'export function save() {}')
  expect(await ask()).toMatchObject({ answered: false, reason: 'workspace_changed' })
})

it.each(['timed-out', 'cancelled'])('stops waiting and stops the question: %s', async (reason) => {
  const { ask, invokeCommand } = await setup()
  invokeCommand.mockImplementationOnce(() => new Promise(() => {}))
  const controller = new AbortController()
  const asked = ask(
    reason === 'cancelled' ? { signal: controller.signal, timeoutMs: 60_000 } : { timeoutMs: 500 }
  )
  await vi.waitFor(() => expect(invokeCommand).toHaveBeenCalledTimes(1))
  if (reason === 'cancelled') {
    controller.abort()
  }
  expect(await asked).toMatchObject({ answered: false, reason })
  await vi.waitFor(() => expect(invokeCommand).toHaveBeenCalledTimes(2))
  const [first, second] = invokeCommand.mock.calls.map(([, input]) => input)
  expect(second).toEqual({ ...Object(first), cancel: true })
})

it('keeps a section within its bytes and says how to get the rest only when there is more', async () => {
  const { ask } = await setup()
  const short = await ask({ maxBytes: 1024 })
  const whole = await ask({ maxBytes: 8000 })
  const section = codePathSection('Code paths', [short])
  expect(section).toContain('quirky plugin tools quirky.code-intelligence --project project:p1')
  expect(codePathSection('Code paths', [whole])).not.toContain('quirky plugin tools')
  const many = codePathSection(
    'Code paths',
    Array.from({ length: 9 }, (_, at) => ({ ...short, text: `${short.text} ${at}` }))
  )
  expect(Buffer.byteLength(many)).toBeLessThanOrEqual(SECTION_BYTES)
  expect(many.startsWith(`Code paths\n${short.text} 0`)).toBe(true)
})

it('answers pipelines by request and refuses the held-out evaluator', async () => {
  const { plugin, ensure, invokeCommand, projectKey, workspaceId } = await setup()
  invokeCommand.mockClear()
  const send = (consumer: string) => {
    const caller = bundledPlugin(consumer, [projectKey])
    return sendPluginRequest(
      caller,
      {
        pluginKey: 'quirky.code-intelligence',
        name: 'cited_summary',
        version: 1,
        projectKey,
        input: { question: { ...impact, index: { workspaceId } } }
      },
      (key) => (key === caller.pluginKey ? caller : (plugin() ?? undefined)),
      () => true,
      ensure
    )
  }
  await expect(send('evaluations')).rejects.toThrow('scope_denied')
  expect(invokeCommand).not.toHaveBeenCalled()
  expect(await send('pipelines')).toMatchObject({
    available: true,
    result: { ask: 'change_impact', generations: [expect.any(String)] }
  })
})
