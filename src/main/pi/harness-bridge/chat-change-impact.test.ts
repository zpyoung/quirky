// What a chat keeps of the plugin's answers, over a plugin whose index and grant a test can change.
// The real plugin answers in config/scripts/pi-bolt-probe/change-impact-cases.mjs.

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inProcessLanguageServers } from '../../language-navigation/in-process-language-servers.test-fixture'
import { ChatChangeImpact } from './chat-change-impact'
import { ChatLanguageTools } from './chat-language-tools'
import type { ChatPluginAnswer } from './chat-plugin-answer'
import type { ImpactProviderSource } from './impact-provider'

const FOLDER = 'folder:notes'
const CHAT = {
  host: 'local',
  workspace: FOLDER,
  workspaceKind: 'folder',
  session: 'chat-1'
} as const
const PROVIDER = {
  pluginKey: 'lab.index',
  name: 'Lab Index',
  generation: 'first',
  projectKey: FOLDER,
  offers: [],
  others: []
}
const QUESTION = {
  question: 'change_impact',
  start: { path: 'src/count.ts', symbol: 'count' },
  missedEdits: false
} as const
const never = new AbortController().signal
const id = (number: number) => number.toString(16).padStart(32, '0')

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chat-impact-')))
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src/count.ts'), 'export const count = () => 1\n')
})
afterEach(() => rm(root, { recursive: true, force: true }))

function user(number: number, more: object = {}) {
  const path = `src/user-${number}.ts`
  const citation = { role: 'site', path, contentDigest: 'f'.repeat(64), range: [3, 0, 3, 9] }
  return {
    id: id(number),
    parent: null,
    direction: 'upstream',
    depth: 1,
    kind: 'call',
    status: 'resolved',
    from: { path, symbol: `use${number}`, surface: 'other' },
    to: { path: 'src/count.ts', symbol: 'count', surface: 'other' },
    citations: [citation],
    ...more
  }
}

/** A chat, and the plugin's state as a test can change it. */
function setup(steps: object[]) {
  const plugin = { index: 1, granted: true, workspaceId: FOLDER, steps }
  const generation = () => ({
    id: id(plugin.index),
    source: { workspaceId: plugin.workspaceId },
    coverage: { complete: true }
  })
  const answers = {
    refresh_index: () => ({ status: 'ready', generation: generation() }),
    index_status: () => ({ status: 'current', generation: generation() }),
    change_impact: () => ({
      status: 'ok',
      generation: generation(),
      steps: plugin.steps,
      cursor: null,
      limits: [],
      omitted: { unvisited: 0, dynamicCalls: 0 }
    }),
    trace_flow: () => null,
    read_module: () => null,
    cancel_refresh: () => ({ status: 'cancelled' })
  }
  const call = vi.fn<ImpactProviderSource['call']>(
    async (_chat, _provider, operation): Promise<ChatPluginAnswer> =>
      plugin.granted
        ? { status: 'ok', value: answers[operation]() }
        : { status: 'gone', reason: 'not-granted' }
  )
  const source: ImpactProviderSource = {
    standing: async () =>
      plugin.granted
        ? { status: 'ready', provider: PROVIDER }
        : { status: 'unavailable', reason: 'not-granted' },
    call
  }
  const tools = new ChatLanguageTools(
    {
      servers: inProcessLanguageServers().servers,
      workspaces: {
        resolveWorkspace: async () => ({ kind: 'folder', path: root, remote: false })
      }
    },
    FOLDER
  )
  const impact = new ChatChangeImpact(source, CHAT, FOLDER, tools)
  const ask = async () => {
    const answer = await impact.ask(QUESTION, never, null)
    if (answer.status !== 'ok') {
      throw new Error(answer.status === 'building' ? answer.status : answer.reason)
    }
    return answer
  }
  return { plugin, impact, call, ask }
}
const many = Array.from({ length: 20 }, (_, at) => user(at + 1))
const EXPIRED = { status: 'unavailable', reason: 'cursor-expired' }

it('gives a long answer in pages, each step once and under the plugin’s own id', async () => {
  const { impact, ask } = setup(many)
  const { steps, cursor, remaining } = await ask()
  expect(steps).toHaveLength(16)
  expect(remaining).toBe(4)
  const next = await impact.more(cursor ?? '', never)
  expect(next).toMatchObject({ status: 'ok', cursor: null, remaining: 0 })
  const rest = next.status === 'ok' ? next.steps : []
  expect([...steps, ...rest].map((step) => step.id)).toEqual(many.map((step) => step.id))
})

it('ends the pages and steps of an answer once the index is another', async () => {
  const { plugin, impact, ask } = setup(many)
  const { cursor, steps } = await ask()
  const [step] = steps
  await expect(impact.expand(step.id.slice(0, 32), never)).resolves.toMatchObject({
    status: 'ok',
    citations: [{ role: 'site', path: 'src/user-1.ts', line: 3 }]
  })
  plugin.index = 2
  await expect(impact.expand(step.id, never)).resolves.toMatchObject(EXPIRED)
  plugin.index = 1
  await expect(impact.more(cursor ?? '', never)).resolves.toMatchObject(EXPIRED)
})

it('forgets every answer with the grant, also when that is given back', async () => {
  const { plugin, impact, call, ask } = setup(many)
  const { cursor } = await ask()
  plugin.granted = false
  call.mockClear()
  await expect(impact.more(cursor ?? '', never)).resolves.toEqual({
    status: 'unavailable',
    reason: 'not-granted'
  })
  expect(call).not.toHaveBeenCalled()
  plugin.granted = true
  await expect(impact.more(cursor ?? '', never)).resolves.toMatchObject(EXPIRED)
})

it('passes nothing on when the grant goes while the plugin answers', async () => {
  const { plugin, impact, call } = setup(many)
  call.mockImplementationOnce(async () => {
    plugin.granted = false
    return { status: 'gone', reason: 'not-granted' }
  })
  await expect(impact.ask(QUESTION, never, null)).resolves.toEqual({
    status: 'unavailable',
    reason: 'not-granted'
  })
})

it('passes on no answer about another workspace', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { plugin, impact } = setup(many)
  plugin.workspaceId = 'folder:other'
  await expect(impact.ask(QUESTION, never, null)).resolves.toEqual({
    status: 'unavailable',
    reason: 'failed'
  })
  warn.mockRestore()
})

it('says where an inferred step ends, and lists a test apart from the code', async () => {
  const { ask } = setup([
    user(1, { status: 'dynamic', reason: 'member_name', stop: 'unproven' }),
    user(2, { from: { path: 'src/count.test.ts', symbol: null, surface: 'other', test: true } })
  ])
  const { steps, tests, gaps } = await ask()
  expect(steps).toMatchObject([{ id: id(1), status: 'dynamic', reason: 'member_name' }])
  expect(tests).toMatchObject([{ step: id(2), path: 'src/count.test.ts', uses: 'count' }])
  expect(gaps).toEqual(['where inferred steps lead to, and their tests: 1'])
})

it('stops the plugin’s refresh with the question', async () => {
  const { impact, call } = setup(many)
  const stop = new AbortController()
  const waits = Promise.withResolvers<ChatPluginAnswer>()
  call.mockImplementationOnce(() => waits.promise)
  const asked = impact.ask(QUESTION, stop.signal, null)
  await vi.waitFor(() => expect(call).toHaveBeenCalledOnce())
  stop.abort(new Error('stopped'))
  await expect(asked).rejects.toThrow('stopped')
  const [refresh, cancel] = call.mock.calls
  expect(cancel?.[2]).toBe('cancel_refresh')
  expect(cancel?.[3]).toEqual({ operationId: refresh?.[3].operationId })
})

const refused = (reason: string): ChatPluginAnswer => ({
  status: 'ok',
  value: { status: 'unavailable', reason }
})

it('waits for a snapshot when others hold all that the plugin may open', async () => {
  const { ask, call } = setup(many)
  call.mockResolvedValueOnce(refused('too_many_handles'))
  await expect(ask()).resolves.toMatchObject({ status: 'ok' })
})

it('asks for a smaller part of a workspace that takes too long to read, and says so', async () => {
  const { ask, call } = setup(many)
  call.mockResolvedValueOnce(refused('timed_out'))
  await expect(ask()).rejects.toThrow('building')
  const { gaps } = await ask()
  expect(gaps).toEqual(['code outside src, because reading all of it took too long'])
  const parts = call.mock.calls.flatMap(([, , operation, { within }]) =>
    operation === 'refresh_index' ? [within] : []
  )
  expect(parts).toEqual([undefined, 'src'])
})
