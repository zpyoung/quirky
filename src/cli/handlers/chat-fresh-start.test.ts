import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch'
import { AgentSessionFreshStartParams } from '../../shared/rpc-contract/structured-agent-session-fresh-start-params'
import { CHAT_FRESH_START_HANDLERS } from './chat-fresh-start'

const SESSION = 'pi_0b1c2d3e_4f5a_4b6c_8d7e_9f0a1b2c3d4e'
const PREVIEW = {
  ok: true,
  previewId: 'preview-1',
  isWorking: true,
  kept: [
    { id: 'm', kind: 'request', text: 'Fix the timeout.', standing: 'approved' },
    { id: 'c', kind: 'claim', text: 'Unit tests', standing: 'unverified' }
  ],
  left: [{ kind: 'agent-messages', count: 4 }],
  endingLimits: ['time'],
  corrections: { remaining: 0 }
}
const PREVIEW_METHOD = 'agentSession.freshStartPreview'
const START_METHOD = 'agentSession.freshStart'

let printed: string[]
beforeEach(() => {
  printed = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void printed.push(String(line)))
})
afterEach(() => vi.restoreAllMocks())

async function run(
  answers: Record<string, unknown>,
  flags: Record<string, string | boolean> = {},
  json = false
) {
  const call = vi.fn(async (method: string, _params: unknown, _options: unknown) => ({
    id: 'req-1',
    ok: true,
    result: answers[method],
    _meta: { runtimeId: 'rt-1' }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the flags, json and the calls this fake answers.
  const ctx = {
    flags: new Map(Object.entries({ session: SESSION, ...flags })),
    client: { call },
    json
  } as unknown as HandlerContext
  const done = CHAT_FRESH_START_HANDLERS['chat fresh-start']!(ctx)
  return { done, call }
}

it('shows what would be carried over, and starts nothing without --yes', async () => {
  const { done, call } = await run({ [PREVIEW_METHOD]: PREVIEW })
  await done
  expect(call.mock.calls.map(([method]) => method)).toEqual([PREVIEW_METHOD])
  const said = printed.join('\n')
  expect(said).toContain('Your request: Fix the timeout.')
  expect(said).toContain('The agent said this passed (not verified): Unit tests')
  expect(said).toContain('4 agent messages')
  expect(said).toContain("This chat's time limit ends with it. The new chat has none.")
  expect(said).toContain('Automatic corrections left: 0')
  expect(said).toContain(`quirky chat fresh-start ${SESSION} --preview preview-1 --yes`)
})

it('starts what an earlier preview showed, without asking for a new one', async () => {
  const { done, call } = await run(
    { [START_METHOD]: { ok: true, sessionId: 'pi_2', agent: 'pi' } },
    { yes: true, preview: 'preview-1', note: ' leave the retries ' },
    true
  )
  await done
  const [[method, params, options]] = call.mock.calls
  expect(method).toBe(START_METHOD)
  expect(AgentSessionFreshStartParams.parse(params)).toMatchObject({
    previewId: 'preview-1',
    note: 'leave the retries',
    envelope: { sessionId: SESSION, expectedRuntimeFence: null }
  })
  expect(options).toMatchObject({ publicContract: true, confirm: true })
  expect(printed.join('\n')).toContain('"startedAs": "pi_2"')
})

it.each([
  ['changed', 'conflict'],
  ['person-only', 'unauthorized'],
  ['agent-running', 'unavailable']
])('fails with a code a script can read when the host says %s', async (reason, code) => {
  const { done } = await run(
    { [PREVIEW_METHOD]: PREVIEW, [START_METHOD]: { ok: false, reason } },
    { yes: true }
  )
  await expect(done).rejects.toMatchObject({ code })
})
