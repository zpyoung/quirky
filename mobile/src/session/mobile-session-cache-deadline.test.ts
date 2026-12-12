import { describe, expect, it } from 'vitest'
import { activeTabCacheDeadline } from './mobile-session-cache-deadline'
import type { MobileSessionTab } from './mobile-session-route-types'

const terminal: MobileSessionTab = {
  type: 'terminal',
  id: 't',
  title: 'Claude',
  terminal: 'h',
  isActive: true,
  promptCacheExpiresAt: 9_000
}
const chat: MobileSessionTab = {
  type: 'agent-session',
  id: 'c',
  title: 'Claude',
  sessionId: 's',
  agent: 'claude',
  isActive: true,
  promptCacheExpiresAt: 7_000
}

describe('active tab cache deadline', () => {
  it('reads the host deadline of a connected terminal or chat', () => {
    expect(activeTabCacheDeadline(terminal, 'connected')).toBe(9_000)
    expect(activeTabCacheDeadline(chat, 'connected')).toBe(7_000)
  })

  it.each(['disconnected', 'connecting', 'reconnecting', 'auth-failed'] as const)(
    'shows nothing while %s',
    (state) => {
      expect(activeTabCacheDeadline(terminal, state)).toBeUndefined()
      expect(activeTabCacheDeadline(chat, state)).toBeUndefined()
    }
  )

  it('shows nothing for an older host, another tab type or no tab', () => {
    expect(
      activeTabCacheDeadline({ ...terminal, promptCacheExpiresAt: undefined }, 'connected')
    ).toBe(undefined)
    expect(
      activeTabCacheDeadline(
        {
          type: 'markdown',
          id: 'm',
          title: 'm',
          filePath: '',
          relativePath: '',
          isDirty: false,
          isActive: true,
          documentVersion: '1'
        },
        'connected'
      )
    ).toBeUndefined()
    expect(activeTabCacheDeadline(undefined, 'connected')).toBeUndefined()
  })
})
