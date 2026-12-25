import { describe, expect, it } from 'vitest'
import { readMobilePeerSession } from './mobile-native-chat-peer-session'

// Hosts of every version answer `agentSession.options`; the phone keeps a composer unless one says peer.
describe('readMobilePeerSession', () => {
  it('reads a peer with its key and whether its session ended', () => {
    expect(
      readMobilePeerSession({
        leadSessionId: 'lead',
        name: 'fable',
        peerKey: 'saved:p1',
        retired: true
      })
    ).toEqual({ leadSessionId: 'lead', name: 'fable', peerKey: 'saved:p1', retired: true })
  })

  it('reads a host that names only the lead and the peer as a live peer with no key', () => {
    expect(readMobilePeerSession({ leadSessionId: 'lead', name: 'fable' })).toEqual({
      leadSessionId: 'lead',
      name: 'fable',
      peerKey: null,
      retired: false
    })
  })

  it('knows a specialist, which takes no consults', () => {
    expect(
      readMobilePeerSession({ leadSessionId: 'lead', name: 'Review: the limit', delegated: true })
    ).toMatchObject({ delegated: true, retired: false })
  })

  it('reads an older host, an ordinary chat or a malformed answer as not a peer', () => {
    expect(readMobilePeerSession(undefined)).toBeNull()
    expect(readMobilePeerSession(null)).toBeNull()
    expect(readMobilePeerSession({ name: 'fable' })).toBeNull()
  })
})
