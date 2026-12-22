import { describe, expect, it, vi } from 'vitest'
import {
  installChatViewHooks,
  hosts,
  render,
  update
} from './MobileNativeChatView.harness.test-fixture'

vi.mock('./MobileNativeChatPeerSessionBanner', () => ({
  MobileNativeChatPeerSessionBanner: 'PeerSessionBanner'
}))

const peer = { leadSessionId: 'lead', name: 'fable', peerKey: 'saved:fable', retired: false }

const drawn = () => [hosts('Composer').length, hosts('PeerSessionBanner').length]

// A peer's tab is a normal structured chat whose composer the read-only banner replaces (SC-17, SC-36).
describe('MobileNativeChatView: a peer session tab', () => {
  installChatViewHooks()

  it('draws the read-only banner in place of the composer', async () => {
    await render({ structuredActivityUi: true, peerSession: peer })

    expect(drawn()).toEqual([0, 1])
    expect(hosts('PeerSessionBanner')[0]!.props.peer).toEqual(peer)
  })

  it('keeps the composer for an ordinary chat and until the host says it is a peer', async () => {
    await render({ structuredActivityUi: true, peerSession: null })
    expect(drawn()).toEqual([1, 0])

    await update({ structuredActivityUi: true, peerSession: undefined })
    expect(drawn()).toEqual([1, 0])

    await update({ structuredActivityUi: true, peerSession: peer })
    expect(drawn()).toEqual([0, 1])

    await update({ structuredActivityUi: true, peerSession: { ...peer, retired: true } })
    expect(drawn()).toEqual([0, 1])
  })
})
