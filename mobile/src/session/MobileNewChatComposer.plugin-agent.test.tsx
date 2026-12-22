import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import { WorkspaceServerContext } from '../transport/workspace-server-context'
import { MobileNewChatComposer } from './MobileNewChatComposer'
import type { MobileNewTabChatOption } from './mobile-new-tab-agent-options'

const AGENT = 'pi-bolt-p0123456789'
const feed = vi.hoisted(() => ({
  snapshot: null as unknown,
  enabled: false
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
  useMobileHostAgentFeed: (_client: unknown, _hostId: unknown, enabled: boolean) => {
    feed.enabled = enabled
    return enabled ? feed.snapshot : null
  }
}))

/** A relayed server's client, whose status answers only when told to. */
function serverNamed(machineName: string) {
  const status = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only status.get is sent through it.
  const client = {
    sendRequest: async () => {
      await status.promise
      return { id: 'rpc-1', ok: true, result: { machineName }, _meta: { runtimeId: 'server' } }
    }
  } as unknown as RpcClient
  return { client, answer: () => status.resolve() }
}

const START: MobileNewTabChatOption = {
  kind: 'chat',
  label: 'Chat',
  engines: [AGENT, 'claude'],
  engine: AGENT,
  pluginAgents: [{ agent: AGENT, name: 'Pi-Bolt' }]
}
let renderer: ReactTestRenderer | null = null

const props = {
  start: START,
  pluginAgentsSupported: true,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every reader of the client is mocked.
  client: {} as RpcClient,
  worktreeId: 'w',
  onClose: vi.fn(),
  onSend: vi.fn()
}

function render(start: MobileNewTabChatOption = START): ReactTestRenderer {
  act(() => {
    renderer = create(createElement(MobileNewChatComposer, { ...props, start }))
  })
  return renderer!
}

/** The host's list changes under the open screen. */
function listAgents(...agents: [string, string][]): void {
  feed.snapshot = {
    agents: new Map(agents.map(([agent, displayName]) => [agent, { agent, displayName }])),
    availability: new Map(),
    rosterChanges: 1
  }
  act(() => renderer!.update(createElement(MobileNewChatComposer, { ...props })))
}

const chips = () =>
  byType('Pressable')
    .filter((node) => node.props.accessibilityState !== undefined)
    .map((node) => ({
      label: node.findAll((child) => String(child.type) === 'Text')[0]!.props.children,
      selected: node.props.accessibilityState.selected
    }))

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
    expect(texts()).toContain('Pi-Bolt isn’t installed on studio.')
  })

  it("names the server a relayed chat runs on, not the paired desktop, once it's known", async () => {
    feed.snapshot = {
      agents: new Map(),
      availability: new Map([
        [AGENT, { agent: AGENT, state: 'refused', detail: { kind: 'program-missing' } }]
      ]),
      rosterChanges: 0
    }
    const server = serverNamed('build-box')
    act(() => {
      renderer = create(
        createElement(
          WorkspaceServerContext.Provider,
          { value: { client: server.client, state: 'connected' } },
          createElement(MobileNewChatComposer, { ...props })
        )
      )
    })
    expect(texts()).toContain('Pi-Bolt isn’t installed.')
    await act(async () => server.answer())
    expect(texts()).toContain('Pi-Bolt isn’t installed on build-box.')
  })

  it('gains an agent the host lists while open, keeping the draft and the selected one', () => {
    render()
    act(() => byType('TextInput')[0]!.props.onChangeText('hello'))
    listAgents([AGENT, 'Pi-Bolt'], ['helper-pabcdef0123', 'Helper'])
    expect(chips()).toEqual([
      { label: 'Pi-Bolt', selected: true },
      { label: 'Claude', selected: false },
      { label: 'Helper', selected: false }
    ])
    expect(byType('TextInput')[0]!.props.value).toBe('hello')
  })

  it('gains its first plugin agent on a screen opened with none', () => {
    render({ kind: 'chat', label: 'Chat', engines: ['claude'], engine: 'claude' })
    expect(feed.enabled).toBe(true)
  })

  it('offers no agent that is switched off in the host chat engines', () => {
    render({ ...START, switchedOffPluginAgents: ['helper-pabcdef0123'] })
    feed.snapshot = {
      agents: new Map([
        [AGENT, { agent: AGENT }],
        ['helper-pabcdef0123', { agent: 'helper-pabcdef0123', displayName: 'Helper' }]
      ]),
      availability: new Map(),
      rosterChanges: 1
    }
    act(() =>
      renderer!.update(
        createElement(MobileNewChatComposer, {
          ...props,
          start: { ...START, switchedOffPluginAgents: ['helper-pabcdef0123'] }
        })
      )
    )
    expect(chips().map((chip) => chip.label)).toEqual(['Pi-Bolt', 'Claude'])
  })

  it('drops an agent the host no longer lists, unless it is the selected one', () => {
    render()
    act(() => byType('TextInput')[0]!.props.onChangeText('hello'))
    listAgents([AGENT, 'Pi-Bolt'], ['helper-pabcdef0123', 'Helper'])
    listAgents()
    expect(chips()).toEqual([
      { label: 'Pi-Bolt', selected: true },
      { label: 'Claude', selected: false }
    ])
    expect(texts()).toContain('The Pi-Bolt plugin is off or removed on studio.')
    expect(byType('TextInput')[0]!.props.value).toBe('hello')
    expect(send().props.disabled).toBe(true)
  })
})
