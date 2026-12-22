import { describe, expect, it, vi } from 'vitest'
import {
  composer,
  hostType,
  installChatViewHooks,
  list,
  render,
  root
} from './MobileNativeChatView.harness.test-fixture'
import { publishMobileHostAgentRows } from './mobile-host-agent-directory'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'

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
vi.mock('./MobileNativeChatComposer', async () => {
  const { composerStub } = await import('./MobileNativeChatView.render-stubs.test-fixture')
  return composerStub()
})

describe("MobileNativeChatView: a plugin agent that can't run", () => {
  installChatViewHooks()

  it('disables only Send, keeps the draft and gives the reason and install command', async () => {
    await render({
      composerText: 'half a thought',
      agentUnavailable: {
        reason: "Pi-Bolt isn't installed on studio.",
        install: 'brew install pi-bolt'
      }
    })

    expect(composer().props).toMatchObject({
      sendDisabled: true,
      disabled: false,
      value: 'half a thought'
    })
    const drawn = root()
      .findAll((node) => hostType(node) === 'Text')
      .map((node) => node.props.children)
    expect(drawn).toContain("Pi-Bolt isn't installed on studio.")
    expect(drawn).toContain('brew install pi-bolt')
  })

  it('says where to act on what the phone can’t', async () => {
    await render({
      agentUnavailable: {
        reason: 'Pi-Bolt needs your approval on studio before it can run.',
        remedy: 'To approve it, open Settings, Plugins on studio.'
      }
    })

    const drawn = root()
      .findAll((node) => hostType(node) === 'Text')
      .map((node) => node.props.children)
    expect(drawn).toContain('To approve it, open Settings, Plugins on studio.')
  })

  it.each(['claude', 'unknown'])('calls an empty chat by the host’s name %s', async (name) => {
    const agent = 'pi-bolt-p0123456789'
    publishMobileHostAgentRows('host-1', [pluginAgentRow(agent, { displayName: name })])

    await render({ agent, status: 'ready' })

    const [title] = list().props.ListEmptyComponent.props.children
    expect(title.props.children).toBe(`Start a chat with ${name}`)
  })

  it('leaves Send alone otherwise', async () => {
    await render({ composerText: 'hello' })
    expect(composer().props.sendDisabled).toBe(false)
  })
})
