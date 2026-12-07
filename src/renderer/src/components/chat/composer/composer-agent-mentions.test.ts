import { describe, expect, it, vi } from 'vitest'

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, vars: Record<string, string> = {}) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => vars[name] ?? '')
}))

import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import {
  agentMentionRoute,
  possibleAgentMentionHandles,
  sendComposerAgentMentions
} from './composer-agent-mentions'

const HANDLES = new Set(['neon', 'alpha'])

const NO_PEERS = new Set<string>()

describe('agentMentionRoute', () => {
  it('pings when every @@ mention is a listed handle, with the mentions taken out of the text', () => {
    expect(agentMentionRoute('@@neon, @@alpha @@neon check the tests', HANDLES, NO_PEERS)).toEqual({
      kind: 'ping',
      mentions: { handles: ['neon', 'alpha'], text: 'check the tests' }
    })
    expect(agentMentionRoute('please @@neon look at this', HANDLES, NO_PEERS)).toEqual({
      kind: 'ping',
      mentions: { handles: ['neon'], text: 'please look at this' }
    })
  })

  it('leaves drafts that name no handle to the ordinary or consult send', () => {
    expect(agentMentionRoute('@@fable is this safe?', HANDLES, NO_PEERS)).toBeNull()
    expect(agentMentionRoute('@@codex/gpt-5.1 review', HANDLES, NO_PEERS)).toBeNull()
    expect(agentMentionRoute('@neon is a file mention', HANDLES, NO_PEERS)).toBeNull()
    expect(agentMentionRoute('```\n@@neon\n```', HANDLES, NO_PEERS)).toBeNull()
  })

  it('refuses a draft that mixes a handle with a peer', () => {
    expect(agentMentionRoute('@@neon @@fable compare', HANDLES, NO_PEERS)).toEqual({
      kind: 'mixed'
    })
  })

  it('resolves a saved peer name before a handle of the same name', () => {
    expect(agentMentionRoute('@@neon hi', HANDLES, new Set(['neon']))).toBeNull()
    expect(possibleAgentMentionHandles('@@neon @@alpha hi', new Set(['neon']))).toEqual(['alpha'])
  })
})

describe('sendComposerAgentMentions', () => {
  it('reuses the ping id when the same draft is sent again after a failure', async () => {
    const refusal = new RuntimeRpcCallError({
      id: '1',
      ok: false,
      error: { code: 'mention_undelivered', message: 'busy' }
    })
    const send = vi
      .fn()
      .mockResolvedValueOnce({ delivery: 'accepted' })
      .mockRejectedValueOnce(refusal)
      .mockResolvedValue({ delivery: 'accepted' })
    let next = 0
    const args = {
      mentions: { handles: ['neon', 'alpha'], text: 'hi' },
      fromSessionId: 'session-1',
      pingIds: new Map<string, string>(),
      createPingId: () => `ping_generated${++next}`,
      send
    }

    expect(await sendComposerAgentMentions(args)).toEqual({
      ok: false,
      message: 'Could not ping @@alpha: busy'
    })
    expect((await sendComposerAgentMentions(args)).ok).toBe(true)

    expect(send.mock.calls.map(([request]) => [request.to, request.pingId])).toEqual([
      ['neon', 'ping_generated1'],
      ['alpha', 'ping_generated2'],
      ['neon', 'ping_generated3'],
      ['alpha', 'ping_generated2']
    ])
  })

  it('refuses a mention with nothing after it without calling the host', async () => {
    const send = vi.fn()
    const outcome = await sendComposerAgentMentions({
      mentions: { handles: ['neon'], text: '' },
      fromSessionId: 'session-1',
      pingIds: new Map(),
      createPingId: () => 'ping_unused000',
      send
    })

    expect(outcome).toEqual({ ok: false, message: 'Write a message after @@neon.' })
    expect(send).not.toHaveBeenCalled()
  })
})
