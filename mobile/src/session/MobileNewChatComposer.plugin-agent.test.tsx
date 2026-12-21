import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import { MobileNewChatComposer } from './MobileNewChatComposer'
import type { MobileNewTabChatOption } from './mobile-new-tab-agent-options'

const AGENT = 'pi-bolt-p0123456789'
const feed = vi.hoisted(() => ({
  snapshot: null as unknown
}))

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('../components/BottomDrawer', () => ({
  BottomDrawer: ({ children }: { children: unknown }) => children
}))
vi.mock('../components/MobileAgentIcon', () => ({ MobileAgentIcon: 'AgentIcon' }))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))
vi.mock('../transport/host-descriptor-store', () => ({
  useHostDescriptor: () => ({ machineName: 'studio' })
}))
vi.mock('./use-mobile-agent-launch-options', () => ({
  useMobileAgentLaunchOptions: () => ({ descriptors: {}, picks: {}, pick: vi.fn() })
}))
vi.mock('./mobile-new-chat-launch', () => ({
  attemptForSubmission: vi.fn(),
  attemptHeldAfter: vi.fn(),
  newChatLaunch: vi.fn(),
  newChatSubmissionKey: vi.fn(),
  NEW_CHAT_NO_ENGINE_MESSAGE: 'none'
}))
vi.mock('./use-mobile-host-agent-feed', () => ({
  useMobileHostAgentFeed: () => feed.snapshot
}))

const START: MobileNewTabChatOption = {
  kind: 'chat',
  label: 'Chat',
  engines: [AGENT, 'claude'],
  engine: AGENT,
  pluginAgents: [{ agent: AGENT, name: 'Pi-Bolt' }]
}
let renderer: ReactTestRenderer | null = null

function render(): ReactTestRenderer {
  act(() => {
    renderer = create(
      createElement(MobileNewChatComposer, {
        start: START,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every reader of the client is mocked.
        client: {} as RpcClient,
        worktreeId: 'w',
        onClose: vi.fn(),
        onSend: vi.fn()
      })
    )
  })
  return renderer!
}

const byType = (type: string) => renderer!.root.findAll((node) => String(node.type) === type)
const texts = () => byType('Text').map((node) => node.props.children)
const send = () => byType('Pressable').find((node) => node.props.accessibilityLabel === 'Send')!

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  feed.snapshot = null
})

describe('a new chat on a plugin agent', () => {
  it('names it with a plugin tag and sends once it can run', () => {
    render()
    act(() => byType('TextInput')[0]!.props.onChangeText('hello'))
    expect(texts()).toContain('Pi-Bolt')
    expect(texts()).toContain('plugin')
    expect(send().props.disabled).toBe(false)
  })

  it("disables Send with the reason and keeps the draft when it can't run", () => {
    feed.snapshot = {
      agents: new Map(),
      availability: new Map([
        [AGENT, { agent: AGENT, state: 'refused', detail: { kind: 'program-missing' } }]
      ]),
      rosterChanges: 0
    }
    render()
    act(() => byType('TextInput')[0]!.props.onChangeText('hello'))
    expect(send().props.disabled).toBe(true)
    expect(byType('TextInput')[0]!.props.value).toBe('hello')
    expect(texts()).toContain("Pi-Bolt isn't installed on studio.")
  })
})
