import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AVATAR_FOCUS_TTL_MS,
  type AgentTarget
} from '../../../../shared/avatar/avatar-agent-contract'
import { avatarFocusStore } from '../../../avatar/avatar-focus-store'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcContext } from '../core'
import { CLIENT_FOCUS_METHODS } from './client-focus'

const CHAT: AgentTarget = { kind: 'chat', sessionId: 'claude_1' }
const DESKTOP = { caller: { kind: 'desktop' } } as const
const PHONE = {
  caller: { kind: 'paired-device', deviceId: 'phone-1' },
  clientKind: 'mobile'
} as const

describe('client.reportFocus', () => {
  let runtime: QuirkyRuntimeService

  function report(target: AgentTarget | null, context: Partial<RpcContext>): Promise<unknown> {
    const [method] = CLIENT_FOCUS_METHODS
    if (!method?.params) {
      throw new Error('client.reportFocus is not registered')
    }
    return Promise.resolve().then(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: params were parsed by this method's own schema.
      method.handler(method.params.parse({ target }) as never, { runtime, ...context })
    )
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_765_000_000_000, toFake: ['Date'] })
    runtime = new QuirkyRuntimeService()
  })
  afterEach(() => {
    runtime.cleanupSubscriptionsForConnection('conn-desktop')
    runtime.cleanupSubscriptionsForConnection('conn-phone')
    avatarFocusStore().drop('inproc')
    vi.useRealTimers()
  })

  it.each<[string, Partial<RpcContext>]>([
    ['no caller identity', {}],
    ['the local CLI an agent runs', { caller: { kind: 'local-cli' } }],
    [
      'a runtime-paired host',
      { caller: { kind: 'paired-device', deviceId: 'd' }, clientKind: 'runtime' }
    ],
    ['the avatar itself', { caller: { kind: 'avatar', sessionId: 'avatar-1' } }]
  ])('refuses %s, so an agent cannot fake focus', async (_name, context) => {
    await expect(report(CHAT, { ...context, connectionId: 'conn-desktop' })).rejects.toMatchObject({
      code: 'unauthorized',
      reason: 'caller_not_allowed'
    })

    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(false)
  })

  it('marks the target focused for a desktop window and a phone until the report lapses', async () => {
    await report(CHAT, { ...DESKTOP, connectionId: 'conn-desktop' })
    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(true)

    vi.setSystemTime(Date.now() + AVATAR_FOCUS_TTL_MS + 1)
    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(false)

    await report(CHAT, { ...PHONE, connectionId: 'conn-phone' })
    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(true)
  })

  it('clears a connection report that names no target', async () => {
    await report(CHAT, { ...DESKTOP, connectionId: 'conn-desktop' })
    await report(null, { ...DESKTOP, connectionId: 'conn-desktop' })

    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(false)
  })

  it('drops a connection report when the connection closes, leaving other connections', async () => {
    await report(CHAT, { ...DESKTOP, connectionId: 'conn-desktop' })
    await report(CHAT, { ...PHONE, connectionId: 'conn-phone' })

    runtime.cleanupSubscriptionsForConnection('conn-desktop')
    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(true)

    runtime.cleanupSubscriptionsForConnection('conn-phone')
    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(false)
  })

  it('keeps reporting after a close registers a fresh cleanup for a reused connection id', async () => {
    await report(CHAT, { ...DESKTOP, connectionId: 'conn-desktop' })
    runtime.cleanupSubscriptionsForConnection('conn-desktop')
    await report(CHAT, { ...DESKTOP, connectionId: 'conn-desktop' })

    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(true)
    runtime.cleanupSubscriptionsForConnection('conn-desktop')
    expect(avatarFocusStore().isFocused(CHAT, Date.now())).toBe(false)
  })
})
