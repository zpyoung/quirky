import { describe, expect, it, vi } from 'vitest'

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, vars: Record<string, string> = {}) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => vars[name] ?? '')
}))

import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { leadingAgentMentions, sendComposerAgentMentions } from './composer-agent-mentions'

const HANDLES = new Set(['neon', 'alpha'])

describe('leadingAgentMentions', () => {
  it('takes every leading listed handle, case-folded, and strips them from the text', () => {
    expect(leadingAgentMentions('  @neon @Alpha @neon  check the tests ', HANDLES)).toEqual({
      handles: ['neon', 'alpha'],
      text: 'check the tests'
    })
  })

  it('stops at the first token that is not a listed handle', () => {
    expect(leadingAgentMentions('@neon @src/app.ts look', HANDLES)).toEqual({
      handles: ['neon'],
      text: '@src/app.ts look'
    })
    expect(leadingAgentMentions('@ghost hi', HANDLES)).toBeNull()
    expect(leadingAgentMentions('hi @neon', HANDLES)).toBeNull()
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
      message: 'Could not ping @alpha: busy'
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

    expect(outcome).toEqual({ ok: false, message: 'Write a message after @neon.' })
    expect(send).not.toHaveBeenCalled()
  })
})
