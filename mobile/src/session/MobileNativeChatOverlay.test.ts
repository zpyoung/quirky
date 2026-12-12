import { createElement, type ReactNode } from 'react'
import type { EdgeInsets, Rect } from 'react-native-safe-area-context'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcSuccess } from '../transport/types'
import { MobileNativeChatOverlay } from './MobileNativeChatOverlay'
import type { MobileNativeChatController } from './use-mobile-native-chat-controller'
import type { MobileChatFork } from './use-mobile-chat-fork'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFillObject: {} },
  View: 'View',
  Pressable: 'Pressable',
  Text: 'Text'
}))

vi.mock('expo-clipboard', async () => {
  const { expoClipboardStub } = await import('./MobileNativeChatView.render-stubs.test-fixture')
  return expoClipboardStub()
})
// The overlay's prose context drags in the markdown chain, which reaches safe-area through
// the full-size sheet and the image viewer; that package's Flow entry fails to parse here
// (Unexpected typeof), so stub it at the native boundary with zero insets/frame. The contexts
// are real createContext values (with those defaults) so every importer gets accurate data.
vi.mock('react-native-safe-area-context', async () => {
  const { createContext, useContext } = await import('react')
  const SafeAreaInsetsContext = createContext<EdgeInsets>({ top: 0, bottom: 0, left: 0, right: 0 })
  const SafeAreaFrameContext = createContext<Rect>({ x: 0, y: 0, width: 0, height: 0 })
  return {
    SafeAreaInsetsContext,
    SafeAreaFrameContext,
    SafeAreaProvider: ({ children }: { children: ReactNode }) => children,
    useSafeAreaInsets: () => useContext(SafeAreaInsetsContext),
    useSafeAreaFrame: () => useContext(SafeAreaFrameContext)
  }
})
vi.mock('./MobileNativeChatView', () => ({
  MobileNativeChatView: (props: { composerTray?: { content?: ReactNode } }) =>
    createElement('ChatView', props, props.composerTray?.content)
}))
vi.mock('./MobileNativeChatSuggestion', () => ({ MobileNativeChatSuggestion: 'PromptSuggestion' }))
vi.mock('../platform/use-reduced-motion', () => ({ useReducedMotionEnabled: () => null }))
vi.mock('./MobileNativeChatQueuedMessages', () => ({ MobileNativeChatQueuedMessages: 'Queued' }))
vi.mock('./MobileNativeChatContextTools', () => ({ MobileNativeChatContextTools: 'ContextTools' }))
vi.mock('lucide-react-native', () => ({ Undo2: 'UndoIcon' }))
vi.mock('./MobileNativeChatBackgroundTasks', () => ({
  MobileNativeChatBackgroundTasks: 'BackgroundTasks'
}))
vi.mock('./MobileNativeChatVisual', () => ({ useMobileNativeChatVisualRenderer: () => null }))
// The overlay loads the full-size sheet only when a block renders expandable; stub its leaf
// here so this suite never executes the native safe-area/clipboard chain behind it.
vi.mock('../components/MobileMarkdownFullSize', () => ({
  MobileMarkdownFullSize: 'MobileMarkdownFullSize'
}))
vi.mock('./MobileNativeChatSkillFileSheet', () => ({
  MobileNativeChatSkillFileSheet: 'SkillFileSheet'
}))
vi.mock('./MobileNativeChatSaveDecisionSheet', () => ({
  MobileNativeChatSaveDecisionSheet: 'SaveDecisionSheet'
}))
vi.mock('./MobileNativeChatRowOverlaysHost', () => ({
  MobileNativeChatRowOverlaysHost: 'View'
}))

function assistantTurn(id: string, text: string): NativeChatMessage {
  return { id, role: 'assistant', blocks: [{ type: 'text', text }], timestamp: 0, source: 'hook' }
}

/** One render of the route: chat visible or not, the transcript it currently
 *  holds, and the agent-status stream behind it. */
type Tick = {
  show?: boolean
  messages?: NativeChatMessage[]
  streamingText?: string
  streamLive?: boolean
  identity?: string
  /** The host says a person's Stop is ending the turn. */
  stopping?: boolean
  acceptsImages?: boolean
  fork?: MobileChatFork
  outbox?: MobileNativeChatController['nativeChatOutbox']
  undo?: { client: Pick<RpcClient, 'sendRequest'>; sessionId: string; epoch: string }
  suggestion?: MobileNativeChatController['nativeChatPromptSuggestion']
  draft?: string
  send?: (text: string) => Promise<boolean>
  hostCommands?: { usage: (() => void) | null; mcp: (() => void) | null }
  /** The structured lane's child work, which mounts the task strip. */
  backgroundTasks?: boolean
  openPrompt?: (promptId: string) => void
}

function overlayElement(tick: Tick): ReturnType<typeof createElement> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the overlay reads only these controller members; the rest of the controller is unreachable from it.
  const controller = {
    showNativeChat: tick.show ?? true,
    nativeChatSession: { messages: tick.messages ?? [], status: 'ready' },
    nativeChatAgent: 'claude',
    nativeChatAcceptsImages: tick.acceptsImages ?? true,
    nativeChatAgentWorking: tick.streamLive ?? false,
    nativeChatTurnIndicator: {
      thinking: false,
      activityText: null,
      stopping: tick.stopping ?? false
    },
    nativeChatStreamingText: tick.streamingText,
    nativeChatStreamLive: tick.streamLive ?? false,
    nativeChatStreamScopeKey: tick.identity ?? 'tab-a',
    nativeChatOffline: tick.outbox?.offline ?? false,
    nativeChatOutbox: tick.outbox,
    nativeChatRewindUndoSource: tick.undo,
    nativeChatPromptSuggestion: tick.suggestion,
    chatPending: [],
    chatImagePreviewsByMessageId: {},
    chatComposerText: tick.draft ?? '',
    getChatComposerEditGeneration: () => 0,
    setChatComposerText: vi.fn(),
    nativeChatQueued: {
      cards: [],
      send: vi.fn(),
      delete: vi.fn(),
      edit: vi.fn(),
      pause: null,
      resume: vi.fn(),
      sessionKey: 'session-a'
    },
    ...(tick.backgroundTasks
      ? {
          nativeChatBackgroundTasks: {
            sessionKey: 'session-a',
            view: { tasks: [], settledTasks: [] }
          },
          nativeChatTaskPrompts: []
        }
      : {}),
    ...(tick.openPrompt ? { openNativeChatPrompt: tick.openPrompt } : {})
  } as unknown as MobileNativeChatController
  return createElement(MobileNativeChatOverlay, {
    controller,
    images: {
      attachments: [],
      isAttaching: false,
      attachImage: vi.fn(async () => undefined),
      removeAttachment: vi.fn(),
      sendNativeChat: tick.send ?? vi.fn(async () => true)
    },
    ...(tick.fork ? { fork: tick.fork } : {}),
    ...(tick.hostCommands ? { hostCommands: tick.hostCommands } : {}),
    onOpenFile: vi.fn(),
    onMicPress: vi.fn(),
    micActive: false,
    dictationMode: 'toggle',
    onMicPressIn: vi.fn(),
    onMicPressOut: vi.fn(),
    inputLockReason: null,
    sendErrorMessage: null,
    onClearSendError: vi.fn(),
    sendSurfaceId: tick.identity ?? 'tab-a',
    sessionId: null,
    getSendCompletionGeneration: () => 0,
    keyboardInset: 0
  })
}

describe('MobileNativeChatOverlay streaming gate', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  async function render(tick: Tick): Promise<void> {
    await act(async () => {
      renderer = create(overlayElement(tick))
    })
  }

  async function update(tick: Tick): Promise<void> {
    await act(async () => {
      renderer?.update(overlayElement(tick))
    })
  }

  it('offers a next message above the composer only while the draft is empty', async () => {
    const suggestion = { turnItemId: 'turn-a', text: 'Add a focused test' }
    await render({ suggestion })
    expect(renderer!.root.findAll((node) => String(node.type) === 'PromptSuggestion')).toHaveLength(
      1
    )

    await update({ suggestion, draft: 'Already writing' })
    expect(renderer!.root.findAll((node) => String(node.type) === 'PromptSuggestion')).toHaveLength(
      0
    )
  })

  /** The bubble text handed to the chat list, or `'hidden'` when chat is off. */
  function streaming(): string | null | 'hidden' {
    const views = renderer!.root.findAll((node) => String(node.type) === 'ChatView')
    return views.length === 0 ? 'hidden' : (views[0].props.streaming as string | null)
  }

  it('keeps streaming a reply that repeats the previous turn as a prefix', async () => {
    const prior = [assistantTurn('a1', 'The tests pass.')]
    await render({ messages: prior })
    expect(streaming()).toBeNull()

    await update({ messages: prior, streamingText: 'The tests', streamLive: true })

    expect(streaming()).toBe('The tests')
  })

  it('drops the streaming bubble once the reply lands as its own turn', async () => {
    const prior = [assistantTurn('a1', 'Done.')]
    await render({ messages: prior })
    await update({ messages: prior, streamingText: 'Done.', streamLive: true })
    expect(streaming()).toBe('Done.')

    await update({
      messages: [...prior, assistantTurn('a2', 'Done.')],
      streamingText: 'Done.',
      streamLive: true
    })

    expect(streaming()).toBeNull()
  })

  it('keeps the bubble across a peek at the terminal view', async () => {
    // Toggling to the terminal unmounts the chat list and unsubscribes its
    // transcript. The gate lives above that boundary, so the baseline survives
    // and the repeated-prefix reply keeps streaming on the way back.
    const prior = [assistantTurn('a1', 'Done.')]
    await render({ messages: prior })
    await update({ messages: prior, streamingText: 'Done.', streamLive: true })
    expect(streaming()).toBe('Done.')

    await update({ show: false, messages: [], streamLive: true })
    expect(streaming()).toBe('hidden')
    // Back on chat the session withholds its transcript until a fresh read
    // settles, so the throttled stream text returns a round trip ahead of it.
    await update({ messages: [], streamLive: true })
    await update({ messages: [], streamingText: 'Done.', streamLive: true })
    await update({ messages: prior, streamingText: 'Done.', streamLive: true })

    expect(streaming()).toBe('Done.')
  })

  it('keeps the bubble across a peek at the terminal taken between turns', async () => {
    // Same toggle, but taken while idle: the transcript empties before the next
    // turn starts, so the gate has to reject that empty tail as a baseline.
    const prior = [assistantTurn('a1', 'Done.')]
    await render({ messages: prior })

    await update({ show: false, messages: [] })
    await update({ show: false, messages: [], streamLive: true })
    await update({ messages: [], streamLive: true })
    await update({ messages: [], streamingText: 'Done.', streamLive: true })
    await update({ messages: prior, streamingText: 'Done.', streamLive: true })

    expect(streaming()).toBe('Done.')
  })

  it('hides a repeated part whose own turn landed during a mid-turn gap', async () => {
    // Between parts the status frame carries no assistant text (a tool call), so
    // the stream goes textless while the turn is still live and the part that
    // just finished lands in the transcript. Re-anchoring on that tick would
    // adopt it as history and render it a second time.
    const prior = [assistantTurn('a1', 'Done.')]
    await render({ messages: prior })
    await update({ messages: prior, streamingText: 'Done.', streamLive: true })
    expect(streaming()).toBe('Done.')

    const landed = [...prior, assistantTurn('a2', 'Done.')]
    await update({ messages: landed, streamLive: true })
    await update({ messages: landed, streamingText: 'Done.', streamLive: true })

    expect(streaming()).toBeNull()
  })

  it("does not carry one chat's baseline into another stream identity", async () => {
    const prior = [assistantTurn('a1', 'Shared answer text')]
    await render({ messages: prior, identity: 'tab-a' })

    await update({
      messages: prior,
      streamingText: 'Shared answer',
      streamLive: true,
      identity: 'tab-b'
    })

    expect(streaming()).toBeNull()
  })
})

describe("MobileNativeChatOverlay while a person's Stop ends the turn", () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  async function steerHeld(tick: Tick): Promise<unknown> {
    await act(async () => {
      renderer = create(overlayElement(tick))
    })
    const view = renderer!.root.find((node) => String(node.type) === 'ChatView')
    // The tray's second child is the queued box; the first is the child-work strip.
    return view.props.composerTray?.content?.props?.children?.[1]?.props?.steerHeld
  }

  it("holds the queued cards' Steer while the agent works and the host says Stopping", async () => {
    expect(await steerHeld({ streamLive: true, stopping: true })).toBe(true)
  })

  it('leaves Steer to the cards otherwise', async () => {
    expect(await steerHeld({ streamLive: true, stopping: false })).toBe(false)
  })
})

describe('MobileNativeChatOverlay attach button', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it.each([true, false])('offers attach only when the agent takes images (%s)', async (accepts) => {
    await act(async () => {
      renderer = create(overlayElement({ acceptsImages: accepts }))
    })
    const view = renderer!.root.find((node) => String(node.type) === 'ChatView')
    expect(typeof view.props.onAttachImage === 'function').toBe(accepts)
  })
})

it('shows the offline outbox without any fork or undo controls', async () => {
  const send = vi.fn(async () => true)
  let rendered: ReactTestRenderer | undefined
  try {
    await act(async () => {
      rendered = create(
        overlayElement({
          send,
          outbox: {
            offline: true,
            idle: true,
            runWhenIdle: (action) => action(),
            cards: [],
            sessionId: 'chat-a',
            send: vi.fn(async () => 'queued' as const),
            resume: vi.fn(),
            discard: vi.fn(),
            edit: vi.fn()
          }
        })
      )
    })
    const root = rendered!.root
    expect(
      root.findAll(
        (node) =>
          String(node.type) === 'Text' &&
          node.props.children === 'Offline · Messages will wait for your desktop'
      )
    ).toHaveLength(1)
    const view = root.find((node) => String(node.type) === 'ChatView')
    await expect(view.props.onSend('Keep this for later')).resolves.toBe(true)
    expect(send).toHaveBeenCalledWith('Keep this for later')
  } finally {
    act(() => rendered?.unmount())
  }
})

it('leaves /btw to a host that does not support finished-response forks', async () => {
  const send = vi.fn(async () => true)
  const run = vi.fn(async () => false)
  let rendered: ReactTestRenderer | undefined
  try {
    await act(async () => {
      rendered = create(
        overlayElement({
          send,
          fork: {
            supported: false,
            unavailable: 'Update the host to fork from a finished response.',
            pending: false,
            latest: 'previous-reply',
            responses: new Map<string, number>(),
            reportError: vi.fn(),
            run
          }
        })
      )
    })
    const view = rendered?.root.find((node) => String(node.type) === 'ChatView')
    await expect(view?.props.onSend('/btw A side question')).resolves.toBe(true)
    expect(send).toHaveBeenCalledWith('/btw A side question')
    expect(run).not.toHaveBeenCalled()
  } finally {
    act(() => rendered?.unmount())
  }
})

it('routes /btw away from the live source and leaves the draft when the side send is unconfirmed', async () => {
  const send = vi.fn(async () => true)
  const run = vi.fn(async () => false)
  let rendered: ReactTestRenderer | undefined
  try {
    await act(async () => {
      rendered = create(
        overlayElement({
          streamLive: true,
          send,
          fork: {
            supported: true,
            unavailable: null,
            pending: false,
            latest: 'previous-reply',
            responses: new Map<string, number>(),
            reportError: vi.fn(),
            run
          }
        })
      )
    })
    const view = rendered?.root.find((node) => String(node.type) === 'ChatView')
    await expect(view?.props.onSend('/btw A side question')).resolves.toBe(false)
    expect(run).toHaveBeenCalledWith({ sideQuestion: 'A side question' })
    expect(send).not.toHaveBeenCalled()
    expect(view?.props.onComposerTextChange).not.toHaveBeenCalled()
  } finally {
    act(() => rendered?.unmount())
  }
})

it.each([true, false])(
  'handles /mcp without sending it to the agent (available: %s)',
  async (available) => {
    const send = vi.fn(async () => true)
    const openMcp = vi.fn()
    let rendered: ReactTestRenderer | undefined
    try {
      await act(async () => {
        rendered = create(
          overlayElement({ send, hostCommands: { usage: null, mcp: available ? openMcp : null } })
        )
      })
      const view = rendered?.root.find((node) => String(node.type) === 'ChatView')
      await act(async () => expect(await view?.props.onSend('/mcp')).toBe(available))
      expect(openMcp).toHaveBeenCalledTimes(available ? 1 : 0)
      expect(send).not.toHaveBeenCalled()
      expect(view?.props.onComposerTextChange).toHaveBeenCalledTimes(available ? 1 : 0)
    } finally {
      act(() => rendered?.unmount())
    }
  }
)

it.each([true, false])('can undo a rewind when fork support is %s', async (supportsFork) => {
  const request = vi.fn(async (): Promise<RpcSuccess> => ({
    id: 'undo',
    ok: true,
    result: { ok: true, operationId: 'rewind-1' },
    _meta: { runtimeId: 'host' }
  }))
  const fork = supportsFork
    ? {
        supported: true,
        unavailable: null,
        pending: false,
        latest: 'previous-reply',
        responses: new Map<string, number>(),
        reportError: vi.fn(),
        run: vi.fn(async () => true)
      }
    : undefined
  let rendered: ReactTestRenderer | undefined
  const undoLabel = (node: ReactTestInstance) =>
    String(node.type) === 'Text' && node.props.children === 'Undo chat rewind'
  try {
    await act(async () => {
      rendered = create(
        overlayElement({
          ...(fork ? { fork } : {}),
          undo: { client: { sendRequest: request }, sessionId: 'chat-a', epoch: 'rewound' }
        })
      )
    })
    const root = rendered!.root
    const sideLabels = root.findAll(
      (node) => String(node.type) === 'Text' && node.props.children === 'Side chat'
    )
    expect(sideLabels).toHaveLength(supportsFork ? 1 : 0)
    const undo = root.find(undoLabel).parent
    await act(async () => undo?.props.onPress())
    expect(request).toHaveBeenLastCalledWith(
      'agentSession.undoRewind',
      { sessionId: 'chat-a', action: 'restore', operationId: 'rewind-1' },
      expect.any(Object)
    )
    expect(root.findAll(undoLabel)).toHaveLength(0)
  } finally {
    act(() => rendered?.unmount())
  }
})

it("opens the prompt a selected task waits on by that prompt's id", async () => {
  const openPrompt = vi.fn()
  let renderer: ReactTestRenderer | null = null
  await act(async () => {
    renderer = create(overlayElement({ backgroundTasks: true, openPrompt }))
  })
  const strip = renderer!.root.find((node) => String(node.type) === 'BackgroundTasks')
  act(() => strip.props.onOpenPrompt('prompt-2'))
  expect(openPrompt).toHaveBeenCalledWith('prompt-2')
  act(() => renderer?.unmount())
})
