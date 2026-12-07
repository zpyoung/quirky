import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AvatarSessionState,
  InboxItem,
  InboxItemKind
} from '../../../src/shared/avatar/avatar-types'
import { avatarFloorPaneKey } from '../../../src/shared/avatar/avatar-floor-pane-key'
import { ASK_REGISTRY_RUNTIME_CAPABILITY } from '../../../src/shared/fork-ask-question-tool/ask-question-capability'
import {
  applyAskStreamFrame,
  EMPTY_ASK_REGISTRY_STATE,
  type AskRegistryState
} from '../ask/ask-registry-state'
import type { AskStreamEvent } from '../ask/ask-stream-frame-schema'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { RootTabBar } from '../navigation/RootTabBar'
import { AvatarScreen } from './AvatarScreen'
import { recordAvatarCapability, selectAvatarHostId } from './avatar-host-store'
import type { AvatarView } from './use-avatar'

const mocks = vi.hoisted(() => {
  const shown: { avatar: AvatarView | null } = { avatar: null }
  // the host's ask registry as the phone's one shared ask.subscribe stream would publish it
  const askListeners = new Set<() => void>()
  const asks: { state: AskRegistryState | null } = { state: null }
  return Object.assign(shown, {
    asks,
    askListeners,
    askStream: {
      getState: () => asks.state,
      isSupported: () => true,
      subscribe: (listener: () => void) => {
        askListeners.add(listener)
        return () => askListeners.delete(listener)
      }
    },
    askAnswerRequest: vi.fn(),
    answerAvatarItem: vi.fn(),
    stopTurn: vi.fn(),
    controllerFor: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
    readAvatarCheck: vi.fn(),
    // the avatar's reply in the thread, in its own turn
    reply: 'PR #418 is green [[checked:chk_1]], and [[checked:chk_old]] was not.',
    session: {
      messages: [
        { id: 'u1', role: 'user', blocks: [], timestamp: null, source: 'transcript' },
        { id: 'a1', role: 'assistant', blocks: [], timestamp: null, source: 'transcript' }
      ]
    },
    turnJournal: {
      submissions: [],
      items: [
        { itemId: 'u1', revision: 0, sequence: 1, observedAt: 1, turnScope: { kind: 'thread' } },
        {
          itemId: 'rec1',
          revision: 0,
          sequence: 2,
          observedAt: 2,
          turnScope: { kind: 'thread' },
          body: { kind: 'turn', turnId: 'turn-a', state: 'completed', userItemId: 'u1' }
        },
        {
          itemId: 'a1',
          revision: 0,
          sequence: 3,
          observedAt: 3,
          turnScope: { kind: 'turn', turnItemId: 'rec1' },
          body: { kind: 'message', role: 'assistant', blocks: [] }
        }
      ].map((entry) =>
        entry.body ? entry : { ...entry, body: { kind: 'message', role: 'user', blocks: [] } }
      )
    }
  })
})

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Linking: { openURL: async () => {} },
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  ListChecks: 'ListChecks',
  MessageCircle: 'MessageCircle',
  Monitor: 'Monitor',
  X: 'X'
}))
vi.mock('expo-router', () => ({ useRouter: () => ({ replace: mocks.replace }) }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../platform/haptics', () => ({ triggerError: () => {}, triggerSelection: () => {} }))
vi.mock('../platform/keyboard-occlusion', () => ({
  useSoftKeyboard: () => ({ height: 0, visible: false })
}))
vi.mock('../transport/host-store', () => ({ loadHostCatalog: async () => [] }))
vi.mock('./use-avatar', () => ({
  useAvatar: () => mocks.avatar,
  answerAvatarItem: mocks.answerAvatarItem
}))
vi.mock('../fork-workstreams/use-workstreams', () => ({ useWorkstreams: () => [] }))
vi.mock('../ask/host-ask-stream', () => ({ hostAskStreamFor: () => mocks.askStream }))
vi.mock('../ask/mobile-ask-operations', () => ({
  askAnswerRun: { request: mocks.askAnswerRequest, interpret: (receipt: unknown) => receipt }
}))
vi.mock('../components/pr-sidebar/MermaidDiagram', () => ({ MermaidDiagram: 'MermaidDiagram' }))
vi.mock('./avatar-claim-reads', () => ({
  readAvatarCheck: mocks.readAvatarCheck,
  readAvatarLogEntry: async () => null
}))
// the overlay's own rows are out of scope; the avatar's reply draws through the claim context it gets
vi.mock('../session/MobileNativeChatOverlay', async () => {
  const { createElement, useContext } = await import('react')
  const { MobileMarkdown } = await import('../components/MobileMarkdown')
  const { MobileNativeChatClaimContext } =
    await import('../session/mobile-native-chat-claim-context')
  return {
    MobileNativeChatOverlay: (props: Record<string, unknown>) => {
      const claims = useContext(MobileNativeChatClaimContext)
      return createElement(
        'MobileNativeChatOverlay',
        props,
        createElement(MobileMarkdown, { content: mocks.reply, renderClaim: claims?.('a1') })
      )
    }
  }
})
vi.mock('../session/use-mobile-native-chat-controller', () => ({
  useMobileNativeChatController: (options: unknown) => ({
    ...mocks.controllerFor(options),
    nativeChatCanStop: true,
    handleNativeChatStop: mocks.stopTurn,
    nativeChatSession: mocks.session,
    nativeChatTurnJournal: mocks.turnJournal,
    nativeChatAgent: 'claude',
    nativeChatCommandRefusalCauses: null,
    nativeChatSessionOptions: null,
    nativeChatSkillCatalogRef: { current: undefined },
    handleNativeChatSendWithOutcome: async () => 'accepted',
    readSeededLaunchDraft: () => null
  })
}))
vi.mock('../session/use-mobile-native-chat-send-error', () => ({
  useMobileNativeChatSendError: () => ({
    message: null,
    show: () => {},
    clear: () => {},
    keepWhile: () => {},
    bannerMountedRef: { current: false }
  })
}))
vi.mock('../session/use-mobile-native-chat-file-attachments', () => ({
  useMobileNativeChatFileAttachments: () => ({ files: [], removeFiles: () => {} })
}))
vi.mock('../session/use-mobile-native-chat-image-attachments', () => ({
  useMobileNativeChatImageAttachments: () => ({ sendNativeChat: async () => true })
}))
vi.mock('../session/use-mobile-native-chat-structured-composer', () => ({
  useMobileNativeChatStructuredComposer: () => null
}))
vi.mock('../session/use-mobile-send-completion-generation', () => ({
  useMobileSendCompletionGeneration: () => () => 0
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answering is mocked above, so the screen only passes this client through.
const client = { sendRequest: vi.fn() } as unknown as RpcClient

function session(overrides: Partial<AvatarSessionState> = {}): AvatarSessionState {
  return {
    status: 'running',
    downReason: null,
    sessionId: 'sess-avatar',
    providerSessionId: null,
    tabId: 'tab-avatar',
    homeWorkspaceKey: 'folder:/avatar',
    engine: 'claude',
    fallbackUntil: null,
    restarts: [],
    turnOriginsByTurnId: {},
    pendingWakes: {},
    updatedAt: 1,
    ...overrides
  }
}

function item(id: string, kind: InboxItemKind, text: string, extra: Partial<InboxItem> = {}) {
  const value: InboxItem = {
    id,
    kind,
    source: { kind: 'loop', id: `src-${id}` },
    originalText: text,
    floor: null,
    blocked: false,
    informational: false,
    holdKey: `loop:${id}:paused`,
    directNotice: null,
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'batched',
    batchId: 'abat_1',
    settledBy: null,
    createdAt: 1,
    updatedAt: 1,
    ...extra
  }
  return value
}

function avatarWith(items: InboxItem[], overrides: Partial<AvatarSessionState> = {}): AvatarView {
  return {
    availability: 'ready',
    state: { session: session(overrides), needsYou: items.length, items },
    thread: { sessionId: 'sess-avatar', tabId: 'tab-avatar', worktreeId: 'folder:/avatar' },
    refresh: mocks.refresh
  }
}

let tree: ReactTestRenderer

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function screen(connState: ConnectionState = 'connected') {
  return createElement(AvatarScreen, {
    hostId: 'host-1',
    client,
    connState,
    hostCapabilities: [ASK_REGISTRY_RUNTIME_CAPABILITY],
    onOpenRules: () => {},
    onOpenHref: () => {}
  })
}

function render(connState: ConnectionState = 'connected'): void {
  act(() => {
    tree = create(screen(connState))
  })
}

function texts(): string[] {
  return tree.root
    .findAll((node) => isHost(node, 'Text'))
    .flatMap((node) => {
      const children: unknown = node.props.children
      return typeof children === 'string' ? [children] : []
    })
}

function cards(): ReactTestInstance[] {
  return tree.root.findAll(
    (node) => isHost(node, 'View') && node.props.testID === 'avatar-needs-you-card'
  )
}

function press(label: string): Promise<void> {
  const button = tree.root.find(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label
  )
  return act(async () => {
    await button.props.onPress()
  })
}

const HOLD_TEXT = [
  'The avatar wants to: start a session in tax-ui',
  '',
  "It starts work you didn't ask for, from a prompt the avatar wrote.",
  '',
  'Prompt it would give the agent, verbatim:',
  'Fix the rounding in invoice totals.',
  '  Keep the API unchanged.'
].join('\n')

function askEvent(askId: string, seq: number, extra: Partial<AskStreamEvent> = {}): AskStreamEvent {
  return {
    seq,
    epoch: 'e1',
    askId,
    paneKey: avatarFloorPaneKey('sess-avatar'),
    worktreeId: null,
    status: 'registered',
    origin: 'cli',
    createdAt: `2026-12-07T00:00:0${seq}.000Z`,
    spec: {
      questions: [
        {
          id: 'allow',
          type: 'confirm',
          header: 'The avatar needs you',
          question: HOLD_TEXT,
          required: true,
          default: false
        }
      ]
    },
    ...extra
  }
}

function publishAsk(event: AskStreamEvent): void {
  act(() => {
    mocks.asks.state = applyAskStreamFrame(mocks.asks.state ?? EMPTY_ASK_REGISTRY_STATE, {
      type: 'event',
      event
    })
    for (const listener of mocks.askListeners) {
      listener()
    }
  })
}

function holdCards(): ReactTestInstance[] {
  return tree.root.findAll(
    (node) => isHost(node, 'View') && node.props.testID === 'avatar-floor-hold-card'
  )
}

beforeEach(() => {
  mocks.asks.state = EMPTY_ASK_REGISTRY_STATE
  mocks.askListeners.clear()
  mocks.askAnswerRequest.mockReset().mockResolvedValue({ committed: true })
  mocks.answerAvatarItem.mockReset()
  mocks.refresh.mockReset()
  mocks.readAvatarCheck.mockReset().mockImplementation(async (_client: unknown, checkId: string) =>
    checkId === 'chk_1' || checkId === 'chk_old'
      ? {
          id: checkId,
          sessionId: 'sess-avatar',
          turnId: checkId === 'chk_1' ? 'turn-a' : 'turn-earlier',
          verb: 'review.checks',
          target: null,
          facts: { label: 'PR #418', state: 'green' },
          at: 0
        }
      : null
  )
})

function overlay(): ReactTestInstance {
  return tree.root.find((node) => isHost(node, 'MobileNativeChatOverlay'))
}

function flatten(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(flatten).join('')
}

afterEach(() => {
  act(() => tree?.unmount())
})

describe('RootTabBar', () => {
  it('appears only once a paired host advertises avatar.v1, with Avatar first (SC-16)', async () => {
    await act(async () => {
      tree = create(createElement(RootTabBar, { active: 'hosts', pairedHostIds: ['host-1'] }))
    })
    expect(tree.toJSON()).toBeNull()

    act(() => recordAvatarCapability('host-1', true))
    const tabs = tree.root.findAll((node) => node.props.accessibilityRole === 'tab')
    expect(tabs.map((tab) => tab.props.accessibilityLabel)).toEqual(['Avatar', 'Hosts'])
    expect(selectAvatarHostId(['a', 'b', 'c'], new Set(['c', 'b']))).toBe('b')

    act(() => recordAvatarCapability('host-1', false))
    expect(tree.toJSON()).toBeNull()
  })
})

describe('AvatarScreen', () => {
  it('shows what needs you one card at a time, and remote decisions open on their host', () => {
    mocks.avatar = avatarWith([
      item('itm_1', 'loop-paused', 'Billing loop paused'),
      item('itm_held', 'ask', 'Still with the avatar', { state: 'held' }),
      item('itm_2', 'workstream-decision', 'Add decimal.js to web?', {
        hostId: 'runtime:build-box',
        source: { kind: 'workstream', id: 'dec_1', worktreeId: 'wt-acme' }
      }),
      item('itm_3', 'ask', 'Which region?', { state: 'direct' })
    ])
    render()

    expect(cards()).toHaveLength(1)
    expect(texts()).toContain('1 of 3')
    expect(texts()).toContain('Billing loop paused')
    expect(texts()).not.toContain('Still with the avatar')

    act(() =>
      tree.root.find((node) => node.props.accessibilityLabel === 'Next item').props.onPress()
    )
    expect(cards()).toHaveLength(1)
    expect(texts()).toContain('2 of 3')
    expect(texts()).toContain('Add decimal.js to web?')
    const openOnHost = tree.root.findAll(
      (node) =>
        isHost(node, 'Pressable') &&
        typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityLabel.startsWith('Open on ')
    )
    expect(openOnHost).toHaveLength(1)
    expect(tree.root.findAll((node) => node.props.accessibilityLabel === 'Your answer')).toEqual([])
  })

  it('clears an answered card, and one answered on the desktop once avatar.state drops it (SC-15)', async () => {
    const paused = item('itm_1', 'loop-paused', 'Billing loop paused')
    const capped = item('itm_2', 'loop-cap', 'Billing loop hit its cap', { updatedAt: 2 })
    mocks.avatar = avatarWith([paused, capped])
    mocks.answerAvatarItem.mockResolvedValue({ kind: 'answered', item: paused })
    render()

    await press('Resume')
    expect(mocks.answerAvatarItem).toHaveBeenCalledWith(client, {
      itemId: 'itm_1',
      optionId: 'resume'
    })
    expect(mocks.refresh).toHaveBeenCalled()
    expect(texts()).not.toContain('Billing loop paused')
    expect(texts()).toContain('Billing loop hit its cap')

    // the desktop answered the cap; the next poll no longer carries it
    mocks.avatar = avatarWith([paused])
    act(() => tree.update(screen()))
    expect(cards()).toEqual([])
  })

  it("answers a select ask from its card with the option's value, read from the host's ask registry", async () => {
    const ask = item('itm_ask', 'ask', 'Which region should the deploy use?', {
      source: { kind: 'ask', id: 'ask_region', worktreeId: 'wt-acme' },
      holdKey: 'ask:local:ask_region'
    })
    mocks.avatar = avatarWith([ask])
    mocks.answerAvatarItem.mockResolvedValue({ kind: 'answered', item: ask })
    render()
    publishAsk(
      askEvent('ask_region', 1, {
        paneKey: 'tab-x:pane',
        worktreeId: 'wt-acme',
        spec: {
          questions: [
            {
              id: 'region',
              type: 'select',
              question: 'Which region should the deploy use?',
              options: [
                { value: 'us-east', label: 'US East' },
                { value: 'eu-west', label: 'EU West' }
              ]
            }
          ]
        }
      })
    )
    expect(tree.root.findAll((node) => node.props.accessibilityLabel === 'Your answer')).toEqual([])

    await press('EU West')
    expect(mocks.answerAvatarItem).toHaveBeenCalledWith(client, {
      itemId: 'itm_ask',
      optionId: 'eu-west'
    })
  })

  it('leaves the model and permission pickers out of the avatar composer', () => {
    mocks.avatar = avatarWith([])
    render('connected')

    expect(overlay().props.sessionOptionsHidden).toBe(true)
  })

  it("stops the avatar's turn from the composer's Stop (SC-10)", () => {
    mocks.avatar = avatarWith([], { status: 'running' })
    render('connected')

    expect(mocks.controllerFor).toHaveBeenLastCalledWith(
      expect.objectContaining({ hostId: 'host-1', activeSessionTabId: 'tab-avatar' })
    )
    const { controller } = overlay().props
    expect(controller.nativeChatCanStop).toBe(true)
    controller.handleNativeChatStop()
    expect(mocks.stopTurn).toHaveBeenCalledTimes(1)
    // a message typed while it works still goes in, queued behind the turn
    expect(overlay().props.inputLockReason).toBeNull()
  })

  it('shows the down banner and locks the composer while the host is unreachable', () => {
    mocks.avatar = avatarWith([])
    render('reconnecting')

    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toHaveLength(1)
    expect(texts().some((text) => text.startsWith("The avatar isn't running"))).toBe(true)
    const overlay = tree.root.find((node) => isHost(node, 'MobileNativeChatOverlay'))
    expect(overlay.props.inputLockReason).toBe('disconnected')

    act(() => tree.update(screen('connected')))
    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toEqual([])
    expect(
      tree.root.find((node) => isHost(node, 'MobileNativeChatOverlay')).props.inputLockReason
    ).toBeNull()

    mocks.avatar = avatarWith([], { status: 'down', downReason: 'crashed' })
    act(() => tree.update(screen('connected')))
    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toHaveLength(1)
  })

  it('draws the reply’s claim markers as a chip from its own turn or plain text, never raw', async () => {
    mocks.avatar = avatarWith([])
    render()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const chips = tree.root.findAll((node) => node.props.testID === 'avatar-claim-checked')
    expect(chips).toHaveLength(1)
    expect(flatten(chips[0]!)).toContain('PR #418 · green · checked')
    expect(flatten(overlay())).toContain('PR #418 is green')
    expect(flatten(overlay())).not.toContain('[[')
  })

  it('shows a card alone over the composer, and no count while the avatar is down', () => {
    const blocked = item('itm_1', 'workstream-decision', 'Add decimal.js to web?', {
      blocked: true,
      source: {
        kind: 'workstream',
        id: 'dec_1',
        workstreamId: 'ACME-412',
        worktreeId: 'repo::/src/tax-ui'
      }
    })
    mocks.avatar = avatarWith([blocked])
    render()
    expect(overlay().props.transcriptHidden).toBe(true)
    expect(texts()).toContain('1 need you')
    expect(texts()).toContain('1 of 1 · blocks tax-ui')
    expect(texts()).toContain('ACME-412 · Workstream decision')

    mocks.avatar = avatarWith([blocked], { status: 'down', downReason: 'crashed' })
    act(() => tree.update(screen()))
    expect(cards()).toHaveLength(1)
    expect(texts()).not.toContain('1 need you')

    mocks.avatar = avatarWith([])
    act(() => tree.update(screen()))
    expect(overlay().props.transcriptHidden).toBe(false)
  })

  it('puts a floor hold first, with its text verbatim, and skips other panes’ asks', () => {
    mocks.avatar = avatarWith([item('itm_1', 'loop-paused', 'Billing loop paused')])
    render()
    publishAsk(askEvent('ask_hold', 1))
    publishAsk(askEvent('ask_other', 2, { paneKey: 'tab-x:pane', worktreeId: 'wt-acme' }))

    expect(holdCards()).toHaveLength(1)
    expect(cards()).toEqual([])
    expect(texts()).toContain('2 need you')
    expect(texts()).toContain('1 of 2 · always comes to you')
    expect(texts()).toContain('The avatar needs you')
    expect(texts()).toContain(HOLD_TEXT)

    act(() =>
      tree.root.find((node) => node.props.accessibilityLabel === 'Next item').props.onPress()
    )
    expect(holdCards()).toEqual([])
    expect(texts()).toContain('2 of 2')
    expect(texts()).toContain('Billing loop paused')
  })

  it('answers a floor hold yes or no through ask.answer, then drops its card', async () => {
    mocks.avatar = avatarWith([])
    render()
    publishAsk(askEvent('ask_a', 1))
    publishAsk(askEvent('ask_b', 2))

    await press('Approve')
    expect(mocks.askAnswerRequest).toHaveBeenLastCalledWith(client, {
      askId: 'ask_a',
      answers: { allow: { value: true, source: 'input' } },
      skipped: []
    })
    expect(holdCards()).toHaveLength(1)
    expect(texts()).toContain('1 of 1 · always comes to you')

    await press('Decline')
    expect(mocks.askAnswerRequest).toHaveBeenLastCalledWith(client, {
      askId: 'ask_b',
      answers: { allow: { value: false, source: 'input' } },
      skipped: []
    })
    expect(holdCards()).toEqual([])
    expect(overlay().props.transcriptHidden).toBe(false)
  })

  it('drops a floor hold settled on the desktop or by its timeout', () => {
    mocks.avatar = avatarWith([item('itm_1', 'loop-paused', 'Billing loop paused')])
    render()
    publishAsk(askEvent('ask_hold', 1))
    expect(holdCards()).toHaveLength(1)

    publishAsk(askEvent('ask_hold', 2, { status: 'timed_out', spec: undefined }))
    expect(holdCards()).toEqual([])
    expect(texts()).toContain('1 of 1')
    expect(texts()).toContain('Billing loop paused')
  })
})
