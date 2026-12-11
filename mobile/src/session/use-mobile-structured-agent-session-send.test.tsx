import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalDispatchState } from '../../../src/shared/agent-session-journal-types'
import { DISPATCH_REJECTED_CANCELLED } from '../../../src/shared/structured-agent-session-dispatch-rejection'
import type {
  AgentSessionSlashCommand,
  AgentSessionSubscribeEvent
} from '../../../src/shared/agent-session-wire'
import type { RpcClient } from '../transport/rpc-client'
import { fieldsOf, ok } from './use-mobile-structured-agent-session-queued.test-fixture'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { structuredSendResultFixture } from './structured-agent-send-result.test-fixture'
import { useMobileStructuredAgentSession } from './use-mobile-structured-agent-session'
import {
  AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-create-capabilities'
import {
  AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-runtime-capabilities'
import { AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY } from '../../../src/shared/native-chat-shared-skills'
import {
  structuredAgentSessionHostSupport,
  type StructuredAgentSessionHostSupport
} from './mobile-structured-agent-session-host-support'
import { agentSessionFailureWords } from '../../../src/shared/agent-session-failure-words'
import { agentSessionFailureFact } from '../../../src/shared/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session-journal-item-key'
import {
  useMobileNativeChatSendError,
  type MobileNativeChatSendErrorDetails
} from './use-mobile-native-chat-send-error'

const asyncStorage = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn()
}))

vi.mock('@react-native-async-storage/async-storage', () => ({ default: asyncStorage }))

function sendResult(dispatchState: AgentJournalDispatchState, reason: string | null = null) {
  return ok({
    ok: true,
    replayed: false,
    fence: 3,
    cursor: { epoch: 'epoch-1', sequence: 1 },
    value: structuredSendResultFixture(dispatchState, reason)
  })
}

function snapshotEvent(): Extract<AgentSessionSubscribeEvent, { type: 'snapshot' }> {
  return {
    type: 'snapshot',
    sessionId: 'session-1',
    fence: 3,
    page: {
      sessionId: 'session-1',
      epoch: 'epoch-1',
      fence: 3,
      direction: 'tail',
      items: [],
      removedItemIds: [],
      submissions: [],
      window: {
        oldest: null,
        newest: null,
        nextCursor: { epoch: 'epoch-1', sequence: 0 }
      },
      liveCursor: { epoch: 'epoch-1', sequence: 0 },
      hasOlder: false,
      hasNewer: false
    }
  }
}

describe('mobile structured send actions', () => {
  let renderer: ReactTestRenderer | null = null
  let hook: ReturnType<typeof useMobileStructuredAgentSession> | null = null
  let banner: ReturnType<typeof useMobileNativeChatSendError> | null = null
  let listener: ((value: unknown) => void) | null = null
  let storedOperations: Map<string, string>
  let agent = 'codex'
  let hostSupport: StructuredAgentSessionHostSupport | null = null
  let skillCatalog: readonly AgentSessionSlashCommand[] | undefined
  const onSendError = vi.fn()
  const sendRequest = vi.fn<RpcClient['sendRequest']>()
  const subscribe = vi.fn<RpcClient['subscribe']>((_method, _params, onData) => {
    listener = onData
    return vi.fn()
  })
  const client: RpcClient = {
    sendRequest,
    subscribe,
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }

  function Harness() {
    banner = useMobileNativeChatSendError({ scopeKey: 'session-1', showToast: vi.fn() })
    banner.bannerMountedRef.current = true
    hook = useMobileStructuredAgentSession({
      client,
      sessionId: 'session-1',
      sourceIdentity: 'host-a\0workspace-a',
      enabled: true,
      connected: true,
      agent,
      hostSupport,
      skillCatalogRef: { current: skillCatalog },
      onSendError
    })
    return createElement('span', null, banner.message)
  }

  async function mountSession(snapshot = snapshotEvent()): Promise<void> {
    act(() => {
      renderer = create(createElement(Harness))
    })
    await vi.waitFor(() => expect(listener).toEqual(expect.any(Function)))
    act(() => listener?.(snapshot))
  }

  function calls() {
    return sendRequest.mock.calls.filter(([method]) => method === 'agentSession.send')
  }

  function sentIds(): string[] {
    return calls().map(([, params]) =>
      String(fieldsOf(fieldsOf(params).envelope).clientOperationId)
    )
  }

  beforeEach(() => {
    vi.clearAllMocks()
    onSendError.mockImplementation((message: string, details?: MobileNativeChatSendErrorDetails) =>
      banner?.show(message, details)
    )

    storedOperations = new Map()
    asyncStorage.getItem.mockImplementation(
      async (key: string) => storedOperations.get(key) ?? null
    )
    asyncStorage.setItem.mockImplementation(async (key: string, value: string) => {
      storedOperations.set(key, value)
    })
    asyncStorage.removeItem.mockImplementation(async (key: string) => {
      storedOperations.delete(key)
    })
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.options' ? ok({ models: [], current: {} }) : ok({})
    )
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    hook = null
    banner = null
    listener = null
    agent = 'codex'
    hostSupport = null
    skillCatalog = undefined
  })

  it('continues only the typed quota cut and refreshes instead of sending a superseded continuation again', async () => {
    hostSupport = { ...structuredAgentSessionHostSupport([]), hostAccountSwitch: true }
    const snapshot = snapshotEvent()
    snapshot.page.items = [
      {
        itemId: 'limited-turn',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'turn', turnId: 'provider-turn', state: 'completed', outcome: 'failure' }
      },
      {
        itemId: 'quota-status',
        revision: 1,
        sequence: 2,
        observedAt: 2,
        turnScope: { kind: 'turn', turnItemId: 'limited-turn' },
        body: {
          kind: 'status',
          ...agentSessionFailureWords(agentSessionFailureFact('usageLimitReached'), {
            surface: 'row'
          })
        }
      }
    ]
    snapshot.page.window = {
      oldest: { epoch: 'epoch-1', sequence: 1 },
      newest: { epoch: 'epoch-1', sequence: 2 },
      nextCursor: { epoch: 'epoch-1', sequence: 2 }
    }
    snapshot.page.liveCursor = { epoch: 'epoch-1', sequence: 2 }
    const resetsAt = Date.now() + 60_000
    let sent = 0
    sendRequest.mockImplementation(async (method) => {
      if (method !== 'agentSession.send') {
        return ok({})
      }
      sent += 1
      if (sent === 1) {
        throw markRpcDeliveryUnknown(new Error('No answer'))
      }
      return ok({
        ok: false,
        refusal: {
          code: 'agent_session_operation_invalid',
          message: 'internal log',
          details:
            sent === 2
              ? { reason: 'usageLimitWaiting', resetsAt }
              : { reason: 'continuationSuperseded' }
        }
      })
    })
    await mountSession(snapshot)
    expect(calls()).toHaveLength(0)
    expect(hook?.usageLimitContinuation?.busy).toBe(false)
    await act(async () => hook?.usageLimitContinuation?.continue())
    expect(calls()).toHaveLength(1)
    await act(async () => hook?.usageLimitContinuation?.continue())
    expect(calls()[1]?.[1]).toEqual(calls()[0]?.[1])
    expect(calls()[0]?.[1]).toEqual({
      envelope: expect.objectContaining({ sessionId: 'session-1', expectedRuntimeFence: 3 }),
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue where you left off.' }]
      },
      usageLimitContinuationOfTurnItemId: 'limited-turn'
    })
    expect(onSendError).toHaveBeenLastCalledWith(expect.stringContaining('It resets at'))
    await act(async () => hook?.usageLimitContinuation?.continue())
    expect(sentIds()[2]).not.toBe(sentIds()[0])
    expect(subscribe).toHaveBeenCalledTimes(2)
    expect(hook?.usageLimitContinuation).toBeNull()
  })

  it.each([
    ['carries the shown model and effort to a host that takes them', true],
    ['sends the old shape to a host that does not', false]
  ])('%s', async (_name, takesOptions) => {
    agent = 'claude'
    hostSupport = structuredAgentSessionHostSupport(
      takesOptions ? [AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY] : []
    )
    const high = [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send'
        ? sendResult('accepted')
        : method === 'agentSession.options'
          ? ok({
              models: [{ id: 'opus[1m]', label: 'Opus', isDefault: true, efforts: high }],
              current: { model: 'opus[1m]', effort: 'high' }
            })
          : ok({})
    )
    await mountSession()
    await act(async () => {
      await vi.waitFor(() =>
        expect(sendRequest.mock.calls.some(([method]) => method === 'agentSession.options')).toBe(
          true
        )
      )
    })
    await act(async () => {
      expect(await hook!.sendWithOutcome('hello')).toBe('accepted')
      expect(await hook!.sendWithOutcome('again')).toBe('accepted')
    })
    for (const [, params] of calls()) {
      if (takesOptions) {
        expect(fieldsOf(params).options).toEqual({ model: 'opus[1m]', effort: 'high' })
      } else {
        expect(fieldsOf(params)).not.toHaveProperty('options')
      }
    }
  })

  it('keeps an open Plan draft off a paired host that silently strips the mode', async () => {
    const capabilities = [AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY]
    hostSupport = structuredAgentSessionHostSupport([
      ...capabilities,
      AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY
    ])
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send'
        ? sendResult('accepted')
        : method === 'agentSession.options' && hostSupport?.interactionMode
          ? ok({ models: [], offersInteractionMode: true, current: { interactionMode: 'plan' } })
          : ok({ models: [], current: {} })
    )
    await mountSession()
    await vi.waitFor(() =>
      expect(hook!.optionSnapshot.find(({ id }) => id === 'interactionMode')).toMatchObject({
        kind: { currentValue: 'plan' },
        settable: true
      })
    )
    await act(async () => {
      expect(await hook!.sendWithOutcome('Check the plan')).toBe('accepted')
    })
    expect(fieldsOf(calls()[0]?.[1]).options).toEqual({ interactionMode: 'plan' })

    sendRequest.mockClear()
    hostSupport = structuredAgentSessionHostSupport(capabilities)
    await act(async () => renderer?.update(createElement(Harness)))
    expect(sendRequest.mock.calls.some(([method]) => method === 'agentSession.options')).toBe(true)
    await act(async () => {
      expect(await hook!.sendWithOutcome('Keep this draft in Plan')).toBe('rejected')
    })
    expect(calls()).toHaveLength(0)
    expect(onSendError).toHaveBeenLastCalledWith(expect.stringContaining('Your draft was not sent'))
  })

  it("keeps a chat's model its CLI stopped listing, and sends on it and its effort", async () => {
    agent = 'claude'
    hostSupport = structuredAgentSessionHostSupport([AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY])
    const opus = {
      id: 'opus',
      label: 'Opus',
      isDefault: true,
      efforts: [{ value: 'high', label: 'High' }]
    }
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send'
        ? sendResult('accepted')
        : method === 'agentSession.modelCatalog'
          ? ok({ origin: 'probe', fetchedAt: 1, models: [opus] })
          : method === 'agentSession.options'
            ? ok({
                // A stopped chat lists the host's rows and its own model.
                models: [
                  opus,
                  { id: 'opus[1m]', label: 'opus[1m]', isDefault: false, efforts: [] }
                ],
                listedModelIds: ['opus'],
                current: { model: 'opus[1m]', effort: 'max' }
              })
            : ok({})
    )
    await mountSession()
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(
        hook!.optionSnapshot.find((descriptor) => descriptor.id === 'model')?.kind
      ).toMatchObject({ currentValue: 'opus[1m]' })
    })
    expect(hook!.optionSnapshot.find((descriptor) => descriptor.id === 'effort')).toMatchObject({
      settable: false,
      kind: { currentValue: 'max' }
    })
    await act(async () => {
      expect(await hook!.sendWithOutcome('hello')).toBe('accepted')
    })
    expect(fieldsOf(calls()[0]![1]).options).toEqual({ model: 'opus[1m]', effort: 'max' })
  })

  it("sends a command the chat's own agent runs as a message, though Codex's host claims it", async () => {
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send' ? sendResult('accepted') : ok({ models: [], current: {} })
    )
    agent = 'opencode'
    await mountSession()
    await act(async () => {
      expect(await hook!.sendWithOutcome('/review')).toBe('accepted')
    })
    expect(calls()).toHaveLength(1)
    expect(onSendError).not.toHaveBeenCalled()
  })

  it.each(['unknown', 'pending', 'accepted'] as const)(
    'a later Send owns a new id even when the earlier host answer was %s',
    async (state) => {
      sendRequest.mockImplementation(async (method) =>
        method === 'agentSession.send' ? sendResult(state) : ok({ models: [], current: {} })
      )
      await mountSession()
      await act(async () => {
        const outcome = state === 'unknown' ? 'unknown' : 'accepted'
        expect(await hook!.sendWithOutcome('same text')).toBe(outcome)
        expect(await hook!.sendWithOutcome('same text')).toBe(outcome)
      })
      expect(new Set(sentIds()).size).toBe(2)
    }
  )

  it('keeps the original unknown host row while allowing another Send', async () => {
    const original = structuredSendResultFixture('unknown')
    if (!('submission' in original)) {
      throw new Error('expected a submission answer')
    }
    const event = snapshotEvent()
    event.page.submissions = [original.submission]
    event.page.items = [
      {
        itemId: 'original-message',
        revision: 1,
        sequence: 1,
        observedAt: 10,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'same text' }] }
      }
    ]
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send' ? sendResult('accepted') : ok({ models: [], current: {} })
    )
    await mountSession()
    act(() => listener?.(event))
    const messages = hook!.session.messages
    expect(messages).toHaveLength(1)
    await act(async () => {
      expect(await hook!.sendWithOutcome('same text')).toBe('accepted')
    })
    // The new send is drawn under its own id until its row lands.
    const sent = agentJournalSubmissionKey(sentIds()[0] ?? '')
    expect(hook!.session.messages.map((message) => message.id)).toEqual([messages[0]?.id, sent])
    expect(hook!.session.messages[0]).toEqual(messages[0])
    expect(event.page.submissions[0]?.dispatchState).toBe('unknown')
    expect(calls()).toHaveLength(1)
  })

  // The recorded row is the message: in place, as not sent, with the sign-in row saying why once.
  it.each(['reply-before-row', 'row-before-commit'] as const)(
    'leaves a recorded rejection to its row, with no banner and nothing handed back, for %s',
    async (order) => {
      const fact = { kind: 'notSignedIn' } as const
      const words = agentSessionFailureWords(fact, { agentName: 'Codex', surface: 'row' })
      const value = structuredSendResultFixture('rejected', words.text)
      if (!('submission' in value)) {
        throw new Error('expected submission')
      }
      value.submission.rejection = fact
      const event = snapshotEvent()
      const sentRow = agentJournalSubmissionKey(value.submission.clientMessageId)
      event.page.items = [
        {
          itemId: 'auth-row',
          sequence: 1,
          revision: 1,
          observedAt: 1,
          body: { kind: 'status', tone: 'error', ...words }
        },
        {
          itemId: sentRow,
          sequence: 2,
          revision: 1,
          observedAt: 2,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'my message' }] }
        }
      ]
      event.page.submissions = [value.submission]
      sendRequest.mockImplementation(async (method) => {
        if (method !== 'agentSession.send') {
          return ok({ models: [], current: {} })
        }
        if (order === 'row-before-commit') {
          listener?.(event)
        }
        return ok({
          ok: true,
          replayed: false,
          fence: 3,
          cursor: { epoch: 'epoch-1', sequence: 1 },
          value
        })
      })
      await mountSession()
      await act(async () => {
        expect(await hook!.sendWithOutcome('my message')).toBe('accepted')
      })
      if (order === 'reply-before-row') {
        act(() => listener?.(event))
      }
      expect(onSendError).not.toHaveBeenCalled()
      expect(renderer!.root.findByType('span').children).toEqual([])
      expect(hook!.session.messages.find((message) => message.id === sentRow)).toMatchObject({
        unsent: true
      })
    }
  )

  it('does not replay an old action after remount', async () => {
    sendRequest.mockImplementation(async (method) => {
      if (method === 'agentSession.send') {
        throw markRpcDeliveryUnknown(new Error('Connection closed'))
      }
      return ok({ models: [], current: {} })
    })
    await mountSession()
    await act(async () => {
      expect(await hook!.sendWithOutcome('survive remount')).toBe('unknown')
    })
    act(() => renderer?.unmount())
    renderer = null
    listener = null
    await mountSession()
    await act(async () => {
      expect(await hook!.sendWithOutcome('survive remount')).toBe('unknown')
    })
    expect(new Set(sentIds()).size).toBe(2)
  })

  it('uses newly uploaded attachment paths for a new action with the same image', async () => {
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send' ? sendResult('unknown') : ok({ models: [], current: {} })
    )
    await mountSession()
    await act(async () => {
      for (const path of ['/tmp/original.png', '/tmp/reuploaded.png']) {
        expect(
          await hook!.sendWithOutcome('describe', undefined, undefined, [
            {
              path,
              previewUri: 'file:///photo.jpg'
            }
          ])
        ).toBe('unknown')
      }
    })
    expect(new Set(sentIds()).size).toBe(2)
    expect(calls()[1]?.[1]).toMatchObject({
      body: {
        blocks: expect.arrayContaining([{ type: 'image-ref', path: '/tmp/reuploaded.png' }])
      }
    })
  })

  it('sends an attached file as a reference after the text, and only images as image blocks', async () => {
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send' ? sendResult('accepted') : ok({ models: [], current: {} })
    )
    await mountSession()
    await act(async () => {
      await hook!.sendWithOutcome('read these', undefined, undefined, [
        { path: '/tmp/shot.png', previewUri: 'file:///shot.png' },
        { kind: 'file', path: '/store/u1/spec.pdf' }
      ])
    })
    expect(calls()[0]?.[1]).toMatchObject({
      body: {
        blocks: [
          { type: 'text', text: 'read these\n@/store/u1/spec.pdf' },
          { type: 'image-ref', path: '/tmp/shot.png' }
        ]
      }
    })
  })

  describe('a skill picked from the shared catalog', () => {
    const unified: AgentSessionSlashCommand = {
      name: 'quirk:brainstorming',
      kind: 'skill',
      path: '/private/skills/brainstorming/SKILL.md',
      source: { kind: 'plugin', label: 'quirk' }
    }

    async function sendPick(capabilities: string[]) {
      agent = 'codex'
      hostSupport = structuredAgentSessionHostSupport(capabilities)
      skillCatalog = [unified]
      sendRequest.mockImplementation(async (method) =>
        method === 'agentSession.send' ? sendResult('accepted') : ok({ models: [], current: {} })
      )
      await mountSession()
      await act(async () => {
        expect(await hook!.sendWithOutcome('/quirk:brainstorming add CSV export')).toBe('accepted')
      })
      return fieldsOf(calls()[0]![1]).body
    }

    it('names the skill by its file when the host merges the catalog and takes refs', async () => {
      const body = await sendPick([
        AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY,
        AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
      ])
      expect(body).toMatchObject({
        blocks: [{ type: 'text', text: '/quirk:brainstorming add CSV export' }],
        skills: [{ name: 'quirk:brainstorming', path: '/private/skills/brainstorming/SKILL.md' }]
      })
    })

    it('queues only the remaining prose when the picked agent drops the starting skill', async () => {
      hostSupport = structuredAgentSessionHostSupport([
        AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY,
        AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY,
        AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY
      ])
      skillCatalog = [unified]
      sendRequest.mockImplementation(async (method) =>
        method === 'agentSession.send' ? sendResult('accepted') : ok({ models: [], current: {} })
      )
      await mountSession()
      await act(async () => hook!.pickMessageAgent('claude'))
      await act(async () => {
        expect(await hook!.sendWithOutcome('$quirk:brainstorming')).toBe('rejected')
        expect(calls()).toHaveLength(0)
        expect(await hook!.sendWithOutcome('$quirk:brainstorming add CSV export')).toBe('accepted')
      })
      expect(calls()[0]?.[1]).toMatchObject({
        queuedAgent: 'claude',
        body: { blocks: [{ type: 'text', text: 'add CSV export' }] }
      })
      expect(fieldsOf(calls()[0]?.[1]).body).not.toHaveProperty('skills')
    })

    it.each([
      ['an older host', []],
      [
        'a host that merges the catalog but refuses refs',
        [AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY]
      ],
      [
        'a host that takes refs but does not merge the catalog',
        [AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY]
      ]
    ])('sends no refs to %s', async (_name, capabilities) => {
      expect(await sendPick(capabilities)).not.toHaveProperty('skills')
    })
  })

  it('reports a send stopped before the agent started it without sending it twice', async () => {
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send'
        ? sendResult('rejected', DISPATCH_REJECTED_CANCELLED)
        : ok({ models: [], current: {} })
    )
    await mountSession()
    await act(async () => {
      expect(await hook!.sendWithOutcome('stopped')).toBe('accepted')
      expect(await hook!.sendWithOutcome('stopped')).toBe('accepted')
    })
    expect(calls()).toHaveLength(2)
    expect(new Set(sentIds()).size).toBe(2)
    expect(onSendError).not.toHaveBeenCalled()
  })

  it.each(['invalid_argument', 'unauthorized'])(
    'a later Send is independent after a %s refusal',
    async (code) => {
      let attempts = 0
      sendRequest.mockImplementation(async (method) => {
        if (method !== 'agentSession.send') {
          return ok({ models: [], current: {} })
        }
        return ++attempts === 1
          ? {
              id: 'request-1',
              ok: false as const,
              error: { code, message: 'Message is not authorized' }
            }
          : sendResult('accepted')
      })
      await mountSession()
      await act(async () => {
        expect(await hook!.sendWithOutcome('again')).toBe('rejected')
        expect(await hook!.sendWithOutcome('again')).toBe('accepted')
      })
      expect(new Set(sentIds()).size).toBe(2)
    }
  )

  it('a new Send goes through after a stale-fence refusal', async () => {
    let attempts = 0
    sendRequest.mockImplementation(async (method) => {
      if (method !== 'agentSession.send') {
        return ok({ models: [], current: {} })
      }
      return ++attempts === 1
        ? ok({
            ok: false,
            refusal: {
              code: 'agent_session_checkpoint_stale',
              message: 'Fence moved',
              currentFence: 3
            }
          })
        : sendResult('accepted')
    })
    await mountSession()
    await act(async () => {
      expect(await hook!.sendWithOutcome('again')).toBe('rejected')
      expect(await hook!.sendWithOutcome('again')).toBe('accepted')
    })
    expect(new Set(sentIds()).size).toBe(2)
  })

  it('never reads an old phone journal, even when storage is full or unreadable', async () => {
    asyncStorage.getItem.mockRejectedValue(new Error('unreadable old journal'))
    asyncStorage.setItem.mockRejectedValue(new Error('disk full'))
    sendRequest.mockImplementation(async (method) =>
      method === 'agentSession.send' ? sendResult('accepted') : ok({ models: [], current: {} })
    )
    await mountSession()
    await act(async () => {
      expect(await hook!.sendWithOutcome('new action')).toBe('accepted')
    })
    expect(asyncStorage.getItem).not.toHaveBeenCalled()
    expect(asyncStorage.setItem).not.toHaveBeenCalled()
    expect(onSendError).not.toHaveBeenCalled()
  })

  it('sends nothing once the action budget expires', async () => {
    await mountSession()
    await act(async () => {
      expect(await hook!.sendWithOutcome('never attempted', undefined, 0)).toBe('rejected')
    })
    expect(calls()).toHaveLength(0)
  })
})
