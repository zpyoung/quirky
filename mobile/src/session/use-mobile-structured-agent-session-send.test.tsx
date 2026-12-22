import AsyncStorage from '@react-native-async-storage/async-storage'
import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { DISPATCH_REJECTED_CANCELLED } from '../../../src/shared/structured-agent-session-dispatch-rejection'
import type { AgentSessionSlashCommand } from '../../../src/shared/agent-session-wire'
import {
  AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-create-capabilities'
import { AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY } from '../../../src/shared/native-chat-shared-skills'
import { agentSessionFailureWords } from '../../../src/shared/agent-session-failure-words'
import { agentSessionFailureFact } from '../../../src/shared/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session-journal-item-key'
import { mountHook } from '../test-support/mounted-react'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { structuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import {
  journalSnapshot,
  sendResult,
  structuredSessionHost
} from './mobile-structured-session.test-fixture'
import { structuredSendResultFixture } from './structured-agent-send-result.test-fixture'
import type { RpcResponse } from '../transport/types'
import { fieldsOf, mutationOk } from './use-mobile-structured-agent-session-queued.test-fixture'
import {
  useMobileNativeChatSendError,
  type MobileNativeChatSendErrorDetails
} from './use-mobile-native-chat-send-error'

const SEND = 'agentSession.send'
const ACCEPTED = { [SEND]: sendResult('accepted') }

function deliveryUnknown(): never {
  throw markRpcDeliveryUnknown(new Error('Connection closed'))
}

describe('mobile structured send actions', () => {
  /** The session with its send errors wired to a mounted banner, as the composer wires them. */
  async function mountSession(
    host: ReturnType<typeof structuredSessionHost>,
    overrides: Parameters<ReturnType<typeof structuredSessionHost>['mount']>[0] = {},
    snapshot = journalSnapshot()
  ) {
    const banner = mountHook(() => {
      const value = useMobileNativeChatSendError({ scopeKey: 'session-1', showToast: vi.fn() })
      value.bannerMountedRef.current = true
      return value
    }, undefined)
    host.onSendError.mockImplementation(
      (message: string, details?: MobileNativeChatSendErrorDetails) =>
        banner.current.show(message, details)
    )
    const hook = await host.mount(overrides, snapshot)
    return { hook, banner }
  }

  it('continues only the typed quota cut and refreshes instead of sending a superseded continuation again', async () => {
    const snapshot = journalSnapshot(
      [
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
      ],
      2
    )
    const resetsAt = Date.now() + 60_000
    let sent = 0
    const host = structuredSessionHost()
    host.reply({
      [SEND]: () => {
        sent += 1
        if (sent === 1) {
          throw markRpcDeliveryUnknown(new Error('No answer'))
        }
        return rpcOk({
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
      }
    })
    const { hook } = await mountSession(
      host,
      { hostSupport: { ...structuredAgentSessionHostSupport([]), hostAccountSwitch: true } },
      snapshot
    )
    const resume = () => act(async () => hook.current.usageLimitContinuation?.continue())
    expect(host.calls(SEND)).toHaveLength(0)
    expect(hook.current.usageLimitContinuation?.busy).toBe(false)
    await resume()
    expect(host.calls(SEND)).toHaveLength(1)
    await resume()
    expect(host.calls(SEND)[1]?.[1]).toEqual(host.calls(SEND)[0]?.[1])
    expect(host.calls(SEND)[0]?.[1]).toEqual({
      envelope: expect.objectContaining({ sessionId: 'session-1', expectedRuntimeFence: 3 }),
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue where you left off.' }]
      },
      usageLimitContinuationOfTurnItemId: 'limited-turn'
    })
    expect(host.onSendError).toHaveBeenLastCalledWith(expect.stringContaining('It resets at'))
    await resume()
    expect(host.operationIds(SEND)[2]).not.toBe(host.operationIds(SEND)[0])
    expect(host.subscribe).toHaveBeenCalledTimes(2)
    expect(hook.current.usageLimitContinuation).toBeNull()
  })

  it.each([
    ['carries the shown model and effort to a host that takes them', true],
    ['sends the old shape to a host that does not', false]
  ])('%s', async (_name, takesOptions) => {
    const high = [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
    const host = structuredSessionHost()
    host.reply({
      ...ACCEPTED,
      'agentSession.options': rpcOk({
        models: [{ id: 'opus[1m]', label: 'Opus', isDefault: true, efforts: high }],
        current: { model: 'opus[1m]', effort: 'high' }
      })
    })
    const { hook } = await mountSession(host, {
      agent: 'claude',
      hostSupport: structuredAgentSessionHostSupport(
        takesOptions ? [AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY] : []
      )
    })
    await act(async () => {
      await vi.waitFor(() => expect(host.calls('agentSession.options').length).toBeGreaterThan(0))
    })
    await act(async () => {
      expect(await hook.current.sendWithOutcome('hello')).toBe('accepted')
      expect(await hook.current.sendWithOutcome('again')).toBe('accepted')
    })
    for (const [, params] of host.calls(SEND)) {
      if (takesOptions) {
        expect(fieldsOf(params).options).toEqual({ model: 'opus[1m]', effort: 'high' })
      } else {
        expect(fieldsOf(params)).not.toHaveProperty('options')
      }
    }
  })

  it("keeps a chat's model its CLI stopped listing, and sends on it and its effort", async () => {
    const opus = {
      id: 'opus',
      label: 'Opus',
      isDefault: true,
      efforts: [{ value: 'high', label: 'High' }]
    }
    const host = structuredSessionHost()
    host.reply({
      ...ACCEPTED,
      'agentSession.modelCatalog': rpcOk({ origin: 'probe', fetchedAt: 1, models: [opus] }),
      // A stopped chat lists the host's rows and its own model.
      'agentSession.options': rpcOk({
        models: [opus, { id: 'opus[1m]', label: 'opus[1m]', isDefault: false, efforts: [] }],
        listedModelIds: ['opus'],
        current: { model: 'opus[1m]', effort: 'max' }
      })
    })
    const { hook } = await mountSession(host, {
      agent: 'claude',
      hostSupport: structuredAgentSessionHostSupport([
        AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY
      ])
    })
    const option = (id: string) =>
      hook.current.optionSnapshot.find((descriptor) => descriptor.id === id)
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(option('model')?.kind).toMatchObject({ currentValue: 'opus[1m]' })
    })
    expect(option('effort')).toMatchObject({ settable: false, kind: { currentValue: 'max' } })
    await act(async () => {
      expect(await hook.current.sendWithOutcome('hello')).toBe('accepted')
    })
    expect(host.request(SEND).params.options).toEqual({ model: 'opus[1m]', effort: 'max' })
  })

  it("sends a command the chat's own agent runs as a message, though Codex's host claims it", async () => {
    const host = structuredSessionHost(ACCEPTED)
    const { hook } = await mountSession(host, { agent: 'opencode' })
    await act(async () => {
      expect(await hook.current.sendWithOutcome('/review')).toBe('accepted')
    })
    expect(host.calls(SEND)).toHaveLength(1)
    expect(host.onSendError).not.toHaveBeenCalled()
  })

  it.each(['unknown', 'pending', 'accepted'] as const)(
    'a later Send owns a new id even when the earlier host answer was %s',
    async (state) => {
      const host = structuredSessionHost({ [SEND]: sendResult(state) })
      const { hook } = await mountSession(host)
      await act(async () => {
        const outcome = state === 'unknown' ? 'unknown' : 'accepted'
        expect(await hook.current.sendWithOutcome('same text')).toBe(outcome)
        expect(await hook.current.sendWithOutcome('same text')).toBe(outcome)
      })
      expect(new Set(host.operationIds(SEND)).size).toBe(2)
    }
  )

  it('keeps the original unknown host row while allowing another Send', async () => {
    const original = structuredSendResultFixture('unknown')
    if (!('submission' in original)) {
      throw new Error('expected a submission answer')
    }
    const event = journalSnapshot(
      [
        {
          itemId: 'original-message',
          revision: 1,
          sequence: 1,
          observedAt: 10,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'same text' }] }
        }
      ],
      0,
      [original.submission]
    )
    const host = structuredSessionHost(ACCEPTED)
    const { hook } = await mountSession(host)
    host.emit(event)
    const messages = hook.current.session.messages
    expect(messages).toHaveLength(1)
    await act(async () => {
      expect(await hook.current.sendWithOutcome('same text')).toBe('accepted')
    })
    // The new send is drawn under its own id until its row lands.
    const sent = agentJournalSubmissionKey(host.operationIds(SEND)[0] ?? '')
    const after = hook.current.session.messages
    expect(after.map((message) => message.id)).toEqual([messages[0]?.id, sent])
    expect(after[0]).toEqual(messages[0])
    expect(event.page.submissions[0]?.dispatchState).toBe('unknown')
    expect(host.calls(SEND)).toHaveLength(1)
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
      const sentRow = agentJournalSubmissionKey(value.submission.clientMessageId)
      const event = journalSnapshot(
        [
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
        ],
        0,
        [value.submission]
      )
      const host = structuredSessionHost()
      host.reply({
        [SEND]: () => {
          if (order === 'row-before-commit') {
            host.emit(event)
          }
          return mutationOk(value)
        }
      })
      const { hook, banner } = await mountSession(host)
      await act(async () => {
        expect(await hook.current.sendWithOutcome('my message')).toBe('accepted')
      })
      if (order === 'reply-before-row') {
        host.emit(event)
      }
      expect(host.onSendError).not.toHaveBeenCalled()
      expect(banner.current.message).toBeNull()
      expect(hook.current.session.messages.find((message) => message.id === sentRow)).toMatchObject(
        {
          unsent: true
        }
      )
    }
  )

  it('does not replay an old action after remount', async () => {
    const host = structuredSessionHost({ [SEND]: deliveryUnknown })
    for (let mounts = 0; mounts < 2; mounts += 1) {
      const { hook } = await mountSession(host)
      await act(async () => {
        expect(await hook.current.sendWithOutcome('survive remount')).toBe('unknown')
      })
      hook.unmount()
    }
    expect(new Set(host.operationIds(SEND)).size).toBe(2)
  })

  it('uses newly uploaded attachment paths for a new action with the same image', async () => {
    const host = structuredSessionHost({ [SEND]: sendResult('unknown') })
    const { hook } = await mountSession(host)
    await act(async () => {
      for (const path of ['/tmp/original.png', '/tmp/reuploaded.png']) {
        expect(
          await hook.current.sendWithOutcome('describe', undefined, undefined, [
            { path, previewUri: 'file:///photo.jpg' }
          ])
        ).toBe('unknown')
      }
    })
    expect(new Set(host.operationIds(SEND)).size).toBe(2)
    expect(host.calls(SEND)[1]?.[1]).toMatchObject({
      body: {
        blocks: expect.arrayContaining([{ type: 'image-ref', path: '/tmp/reuploaded.png' }])
      }
    })
  })

  it('sends an attached file as a reference after the text, and only images as image blocks', async () => {
    const host = structuredSessionHost(ACCEPTED)
    const { hook } = await mountSession(host)
    await act(async () => {
      await hook.current.sendWithOutcome('read these', undefined, undefined, [
        { path: '/tmp/shot.png', previewUri: 'file:///shot.png' },
        { kind: 'file', path: '/store/u1/spec.pdf' }
      ])
    })
    expect(host.calls(SEND)[0]?.[1]).toMatchObject({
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
      name: 'quirk:planning',
      kind: 'skill',
      path: '/private/skills/planning/SKILL.md',
      source: { kind: 'plugin', label: 'quirk' }
    }

    async function sendPick(capabilities: string[]) {
      const host = structuredSessionHost(ACCEPTED)
      const { hook } = await mountSession(host, {
        hostSupport: structuredAgentSessionHostSupport(capabilities),
        skillCatalogRef: { current: [unified] }
      })
      await act(async () => {
        expect(await hook.current.sendWithOutcome('/quirk:planning add CSV export')).toBe(
          'accepted'
        )
      })
      return host.request(SEND).params.body
    }

    it('names the skill by its file when the host merges the catalog and takes refs', async () => {
      const body = await sendPick([
        AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY,
        AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
      ])
      expect(body).toMatchObject({
        blocks: [{ type: 'text', text: '/quirk:planning add CSV export' }],
        skills: [{ name: 'quirk:planning', path: '/private/skills/planning/SKILL.md' }]
      })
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
    const host = structuredSessionHost({
      [SEND]: sendResult('rejected', DISPATCH_REJECTED_CANCELLED)
    })
    const { hook } = await mountSession(host)
    await act(async () => {
      expect(await hook.current.sendWithOutcome('stopped')).toBe('accepted')
      expect(await hook.current.sendWithOutcome('stopped')).toBe('accepted')
    })
    expect(host.calls(SEND)).toHaveLength(2)
    expect(new Set(host.operationIds(SEND)).size).toBe(2)
    expect(host.onSendError).not.toHaveBeenCalled()
  })

  /** A first refused Send, then an accepted one under its own id. */
  async function expectIndependentResend(refusal: RpcResponse) {
    let attempts = 0
    const host = structuredSessionHost({
      [SEND]: () => (++attempts === 1 ? refusal : sendResult('accepted'))
    })
    const { hook } = await mountSession(host)
    await act(async () => {
      expect(await hook.current.sendWithOutcome('again')).toBe('rejected')
      expect(await hook.current.sendWithOutcome('again')).toBe('accepted')
    })
    expect(new Set(host.operationIds(SEND)).size).toBe(2)
  }

  it.each(['invalid_argument', 'unauthorized'])(
    'a later Send is independent after a %s refusal',
    async (code) => {
      await expectIndependentResend(rpcFail('Message is not authorized', code))
    }
  )

  it('a new Send goes through after a stale-fence refusal', async () => {
    await expectIndependentResend(
      rpcOk({
        ok: false,
        refusal: {
          code: 'agent_session_checkpoint_stale',
          message: 'Fence moved',
          currentFence: 3
        }
      })
    )
  })

  it('never reads an old phone journal, even when storage is full or unreadable', async () => {
    vi.mocked(AsyncStorage.getItem).mockRejectedValue(new Error('unreadable old journal'))
    vi.mocked(AsyncStorage.setItem).mockRejectedValue(new Error('disk full'))
    const host = structuredSessionHost(ACCEPTED)
    const { hook } = await mountSession(host)
    await act(async () => {
      expect(await hook.current.sendWithOutcome('new action')).toBe('accepted')
    })
    expect(AsyncStorage.getItem).not.toHaveBeenCalled()
    expect(AsyncStorage.setItem).not.toHaveBeenCalled()
    expect(host.onSendError).not.toHaveBeenCalled()
  })

  it('sends nothing once the action budget expires', async () => {
    const host = structuredSessionHost()
    const { hook } = await mountSession(host)
    await act(async () => {
      expect(await hook.current.sendWithOutcome('never attempted', undefined, 0)).toBe('rejected')
    })
    expect(host.calls(SEND)).toHaveLength(0)
  })
})
