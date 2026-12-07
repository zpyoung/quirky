import { describe, expect, it } from 'vitest'
import { AVATAR_FOCUS_TTL_MS, type AgentTarget } from '../../shared/avatar/avatar-agent-contract'
import { AvatarFocusStore } from './avatar-focus-store'

const CHAT: AgentTarget = { kind: 'chat', sessionId: 'claude_1' }
const OTHER_CHAT: AgentTarget = { kind: 'chat', sessionId: 'claude_2' }
const WORKER: AgentTarget = { kind: 'worker', runId: 'run1', workerId: 'w1' }

describe('AvatarFocusStore', () => {
  it('reports focus on exactly the target a connection named', () => {
    const store = new AvatarFocusStore()
    store.report('c1', CHAT, 1000)

    expect(store.isFocused(CHAT, 1000)).toBe(true)
    expect(store.isFocused(OTHER_CHAT, 1000)).toBe(false)
    expect(store.isFocused({ kind: 'terminal', handle: 'claude_1' }, 1000)).toBe(false)
  })

  it('lets a report lapse after the TTL and a refresh extend it', () => {
    const store = new AvatarFocusStore()
    store.report('c1', CHAT, 0)

    expect(store.isFocused(CHAT, AVATAR_FOCUS_TTL_MS)).toBe(true)
    expect(store.isFocused(CHAT, AVATAR_FOCUS_TTL_MS + 1)).toBe(false)

    store.report('c1', CHAT, 100_000)
    expect(store.isFocused(CHAT, 100_000 + AVATAR_FOCUS_TTL_MS)).toBe(true)
  })

  it('keeps the latest report per connection and clears it on null or drop', () => {
    const store = new AvatarFocusStore()
    store.report('c1', CHAT, 0)
    store.report('c1', WORKER, 1)
    expect(store.isFocused(CHAT, 2)).toBe(false)
    expect(store.isFocused(WORKER, 2)).toBe(true)

    store.report('c1', null, 3)
    expect(store.isFocused(WORKER, 3)).toBe(false)

    store.report('c1', CHAT, 4)
    store.drop('c1')
    expect(store.isFocused(CHAT, 5)).toBe(false)
  })

  it('stays focused while any one connection still looks at the target', () => {
    const store = new AvatarFocusStore()
    store.report('desktop', CHAT, 0)
    store.report('phone', CHAT, 0)
    store.drop('desktop')

    expect(store.isFocused(CHAT, 1)).toBe(true)
  })
})
