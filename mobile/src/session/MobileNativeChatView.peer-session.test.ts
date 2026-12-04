import { describe, expect, it, vi } from 'vitest'
import {
  installChatViewHooks,
  hostType,
  render,
  root,
  update
} from './MobileNativeChatView.harness.test-fixture'

vi.mock('react-native', async () => {
  const { reactNativeStub } = await import('./MobileNativeChatView.render-stubs.test-fixture')
  return reactNativeStub()
})
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('react-native-gesture-handler', async () => {
  const { gestureHandlerStub } = await import('./MobileNativeChatView.render-stubs.test-fixture')
  return gestureHandlerStub()
})
vi.mock('lucide-react-native', () => ({
  ArrowDown: 'ArrowDown',
  ChevronsDownUp: 'ChevronsDownUp',
  ChevronsUpDown: 'ChevronsUpDown',
  Square: 'Square'
}))
vi.mock('./MobileNativeChatMessage', () => ({ MobileNativeChatMessage: 'ChatMessage' }))
vi.mock('./MobileNativeChatLiveLine', () => ({ MobileNativeChatLiveLine: 'LiveStatus' }))
vi.mock('./MobileNativeChatAsk', () => ({ MobileNativeChatAsk: 'ChatAsk' }))
vi.mock('./MobileNativeChatPermission', () => ({ MobileNativeChatPermission: 'ChatPermission' }))
vi.mock('./MobileNativeChatQuestion', () => ({ MobileNativeChatQuestion: 'ChatQuestion' }))
vi.mock('../components/ActionSheetModal', () => ({ ActionSheetModal: 'ActionSheetModal' }))
vi.mock('./MobileNativeChatPeerSessionBanner', () => ({
  MobileNativeChatPeerSessionBanner: 'PeerSessionBanner'
}))
vi.mock('./MobileNativeChatComposer', async () => {
  const { composerStub } = await import('./MobileNativeChatView.render-stubs.test-fixture')
  return composerStub()
})

const peer = { leadSessionId: 'lead', name: 'fable', peerKey: 'saved:fable', retired: false }

function drawn(type: string): number {
  return root().findAll((node) => hostType(node) === type).length
}

// A peer's tab is a normal structured chat whose composer the read-only banner replaces (SC-17, SC-36).
describe('MobileNativeChatView: a peer session tab', () => {
  installChatViewHooks()

  it('draws the read-only banner in place of the composer', async () => {
    await render({ structuredActivityUi: true, peerSession: peer })

    expect(drawn('Composer')).toBe(0)
    const banner = root().find((node) => hostType(node) === 'PeerSessionBanner')
    expect(banner.props.peer).toEqual(peer)
  })

  it('keeps the composer for an ordinary chat and until the host says it is a peer', async () => {
    await render({ structuredActivityUi: true, peerSession: null })
    expect([drawn('Composer'), drawn('PeerSessionBanner')]).toEqual([1, 0])

    await update({ structuredActivityUi: true, peerSession: undefined })
    expect([drawn('Composer'), drawn('PeerSessionBanner')]).toEqual([1, 0])

    await update({ structuredActivityUi: true, peerSession: peer })
    expect([drawn('Composer'), drawn('PeerSessionBanner')]).toEqual([0, 1])

    await update({ structuredActivityUi: true, peerSession: { ...peer, retired: true } })
    expect([drawn('Composer'), drawn('PeerSessionBanner')]).toEqual([0, 1])
  })
})
