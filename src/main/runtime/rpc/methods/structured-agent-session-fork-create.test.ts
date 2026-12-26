import '../unused-default-rpc-methods.test-fixture'
// The fork's own create, run for real against a host, its record store and operation ledger: the
// other fork suites stub `create`, so nothing there would notice an envelope the host refuses.

import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import { agentJournalTurnBody } from '../../../../shared/agent-session-turn-record'
import type { AgentSessionCompletedFork } from '../../../../shared/rpc-contract/structured-agent-session-params'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../shared/view-spec/view-spec-catalog-interaction'
import { hostTestAttachParams } from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  REST_TEST_SESSION as SESSION,
  type RestTestRig
} from '../../../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcResponse } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { STRUCTURED_AGENT_SESSION_FORK_METHODS } from './structured-agent-session-fork'
import { FORK_ITEM_IDENTITY } from './structured-agent-session-fork-seed'
import {
  journaledViews,
  openView,
  replyToView
} from './structured-agent-session-view-calls.test-fixture'

const CLIENT = {
  clientId: 'device-1',
  clientKind: 'runtime' as const,
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}

let rig: RestTestRig
let publishTab: MockInstance<QuirkyRuntimeService['publishStructuredAgentSessionTab']>

// The host test data dates its ids at HOST_TEST_NOW, weeks ahead of the real clock the fork's own
// id is minted from; the ledger refuses ids dated past its skew, so every id here is dated now.
const operationIdNow = () => createStructuredAgentSessionOperationId(randomUUID)

/** A real runtime, so the dispatcher's own calls are the real ones; only what a fork's create asks
 *  of the runtime past the host is stood in: intent resolution, the workspace path and the tab. */
function forkRuntime(): QuirkyRuntimeService {
  const runtime = new QuirkyRuntimeService()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope }) => {
      const { providerHandle: _handle, ...resolved } = hostTestAttachParams(null)
      return { ...resolved, envelope: { ...resolved.envelope, ...envelope } }
    }
  )
  vi.spyOn(runtime, 'resolveStructuredAgentSessionLocalWorkspacePath').mockResolvedValue(null)
  publishTab = vi.spyOn(runtime, 'publishStructuredAgentSessionTab').mockResolvedValue(undefined)
  return runtime
}

async function fork(
  completed?: AgentSessionCompletedFork,
  expectedRuntimeFence: number | null = null
): Promise<RpcResponse | undefined> {
  const fields = completed ? { completed } : {}
  const replies: RpcResponse[] = []
  const dispatcher = new RpcDispatcher({
    runtime: forkRuntime(),
    methods: STRUCTURED_AGENT_SESSION_FORK_METHODS
  })
  await dispatcher.dispatchStreaming(
    {
      id: 'request-1',
      authToken: 'token',
      method: 'agentSession.fork',
      params: {
        ...fields,
        envelope: {
          sessionId: SESSION,
          clientOperationId: operationIdNow(),
          expectedRuntimeFence,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.fork',
            sessionId: SESSION,
            fields
          })
        }
      }
    },
    (raw) => replies.push(JSON.parse(raw)),
    CLIENT
  )
  return replies[0]
}

beforeEach(async () => {
  rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000 } })
  rig.clock.now = Date.now()
  setStructuredAgentSessionHost(rig.host)
})

afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

async function attachSource() {
  const attached = await rig.host.attach(
    REST_TEST_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId: SESSION,
        clientOperationId: operationIdNow(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
    })
  )
  if (!attached.ok) {
    throw new Error(attached.refusal.message)
  }
  return attached
}

function forkedSessionId(reply: RpcResponse | undefined): string {
  const result = reply?.ok && 'result' in reply ? reply.result : null
  if (
    !result ||
    typeof result !== 'object' ||
    !('sessionId' in result) ||
    typeof result.sessionId !== 'string'
  ) {
    throw new Error(`the fork made no chat: ${JSON.stringify(reply)}`)
  }
  return result.sessionId
}

describe('agentSession.fork through the real create', () => {
  it('creates a chat the host records and lists a tab for', async () => {
    await attachSource()

    const reply = await fork()

    expect(reply).toMatchObject({ ok: true, result: { ok: true } })
    const sessionId = forkedSessionId(reply)
    expect(rig.store.getRecord(sessionId)).toMatchObject({ provider: 'codex' })
    expect(publishTab).toHaveBeenCalledWith(expect.objectContaining({ sessionId }))
  })

  it('keeps a fork of a read-only chat read-only, without the limits of the first', async () => {
    await attachSource()
    const held = { v: 1, isIsolated: true, access: 'read-only' } as const
    await rig.store.transitionHandoff(SESSION, (record) => ({
      ...record,
      launchBounds: { ...held, costMicros: 5_000_000, deadlineAt: 1 }
    }))

    const copy = forkedSessionId(await fork())

    expect(rig.store.getRecord(copy)?.launchBounds).toEqual(held)
  })

  it('makes no fork of a chat with bounds it can’t read, which would have none', async () => {
    await attachSource()
    await rig.store.transitionHandoff(SESSION, (record) => ({
      ...record,
      launchBounds: { v: 1, access: 'read-only' }
    }))

    expect(await fork()).toMatchObject({ result: { ok: false } })
    expect(rig.store.listRecords().map(({ sessionId }) => sessionId)).toEqual([SESSION])
  })

  it('keeps what a chat was started fresh for, unless the person cleared it', async () => {
    const { fence } = await attachSource()
    const journal = await rig.host.conversationJournal(SESSION)
    const asked = ['Fix the timeout.']
    await journal.appendItem(
      FORK_ITEM_IDENTITY,
      { kind: 'fork', fromSessionId: 'stalled', freshStart: true, asked },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const opening = async () => {
      const { items } = await rig.host.journalSnapshot(forkedSessionId(await fork()))
      return items.find(({ body }) => body.kind === 'fork')?.body
    }
    expect(await opening()).toEqual({ kind: 'fork', fromSessionId: SESSION, asked })

    await journal.appendItem(
      { provider: 'quirky', clientMessageId: 'cleared' },
      {
        kind: 'status',
        text: 'Context cleared',
        contextClear: { operationId: 'clear', afterFence: fence, clearedAt: 1 }
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    expect(await opening()).toEqual({ kind: 'fork', fromSessionId: SESSION })
  })

  it('copies decisions as history: neither copy takes an answer, and the original still does', async () => {
    await attachSource()
    const decision = INTERACTIVE_VIEW_EXAMPLES.action
    const answer = (viewId: string, expectedVersion: number, sessionId = SESSION) =>
      replyToView(
        { viewId, expectedVersion, actionId: 'keep', values: {} },
        { sessionId, operationId: operationIdNow() }
      )
    const answered = await openView(decision, {}, operationIdNow())
    const accepted = await answer(answered, 1)
    expect(accepted).toMatchObject({ ok: true })
    await vi.waitFor(async () => expect(await rig.host.isWorking(SESSION)).toBe(false))
    const open = await openView(decision, {}, operationIdNow())

    const copy = forkedSessionId(await fork())

    const copied = await rig.host.journalSnapshot(copy)
    expect(await journaledViews(rig.host, copy)).toMatchObject([
      { viewId: answered, version: 2, interaction: { reply: accepted.reply } },
      { viewId: open, version: 2, closed: true }
    ])
    expect(await answer(answered, 2, copy)).toMatchObject({
      reason: 'answered',
      reply: accepted.reply
    })
    expect(await answer(open, 1, copy)).toEqual({ ok: false, reason: 'closed' })
    expect(await answer(open, 2, copy)).toEqual({ ok: false, reason: 'closed' })
    expect((await rig.host.journalSnapshot(copy)).items).toEqual(copied.items)
    expect(await answer(open, 1)).toMatchObject({ ok: true })
  })

  it('copies a card that is kept current as one that ended, and leaves the original alone', async () => {
    const attached = await attachSource()
    const journal = await rig.host.conversationJournal(SESSION)
    await journal.appendItem(
      { provider: 'quirky', clientMessageId: 'turn' },
      agentJournalTurnBody({
        turnId: 'turn',
        state: 'completed',
        outcome: 'success',
        userItemId: 'quirky:asked',
        startedAt: 1,
        completedAt: 2
      }),
      { fence: attached.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const report = { template: 'progress.v1', title: 'Fixing the retry' }
    const { cards } = rig.host.views.reports(SESSION)
    const shown = await cards.show({ callId: 'call', report }, new AbortController().signal)
    expect(shown).toMatchObject({ ok: true })
    const rowsOf = async (sessionId: string) =>
      (await rig.host.journalSnapshot(sessionId)).items
        .filter(({ itemId }) => itemId.includes('visual'))
        .map(({ body }) => JSON.stringify(body))
    const original = await rowsOf(SESSION)

    const copied = await rowsOf(forkedSessionId(await fork()))

    expect(copied).toHaveLength(2)
    for (const row of copied) {
      expect(row).toContain('The agent finished its run')
      expect(row).toContain('ended when this chat was forked')
      expect(row).not.toContain('kept current')
    }
    expect(await rowsOf(SESSION)).toEqual(original)
    expect(original.join()).toContain('kept current until your next message')
  })

  it.each(['accepted', 'unknown'] as const)(
    'publishes the side chat but only confirms provider-accepted delivery (%s)',
    async (delivery) => {
      const threadId = randomUUID()
      const acquire = rig.adapter.acquire.getMockImplementation()
      if (!acquire) {
        throw new Error('No scripted Codex acquisition')
      }
      rig.adapter.acquire.mockImplementation(async (input) => {
        const child = await acquire(input)
        if (input.identity.sessionId === SESSION) {
          return child
        }
        if (!child.link) {
          throw new Error('No scripted handle')
        }
        return {
          ...child,
          link: { ...child.link, handle: codexProviderHandle(threadId), origin: 'created' }
        }
      })
      rig.adapter.dispatch.mockResolvedValueOnce(
        delivery === 'accepted'
          ? {
              state: 'accepted',
              providerIdentity: { provider: 'codex', threadId, turnId: 'side-turn', ordinal: 0 }
            }
          : { state: 'unknown', reason: 'Answer lost' }
      )
      const attached = await attachSource()
      const journal = await rig.host.conversationJournal(SESSION)
      const context = { fence: attached.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      const question = { provider: 'quirky', clientMessageId: 'prior-question' } as const
      const reply = { provider: 'quirky', clientMessageId: 'prior-reply' } as const
      await journal.appendItem(
        question,
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Prior question' }]
        },
        context
      )
      await journal.appendItem(
        reply,
        {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Prior reply' }]
        },
        context
      )
      const result = await fork(
        { sideQuestion: 'Only in the side chat', throughItemId: agentJournalItemKey(reply) },
        attached.fence
      )
      const expectedDelivery = delivery === 'accepted' ? true : undefined
      expect(result).toMatchObject({ ok: true, result: { ok: true } })
      const answer = result?.ok && 'result' in result ? result.result : null
      if (
        !answer ||
        typeof answer !== 'object' ||
        !('sessionId' in answer) ||
        typeof answer.sessionId !== 'string'
      ) {
        throw new Error('No side chat id')
      }
      expect('questionAccepted' in answer ? answer.questionAccepted : undefined).toBe(
        expectedDelivery
      )
      const child = await rig.host.journalSnapshot(answer.sessionId)
      expect(child.items.map(({ itemId }) => itemId)).toContain(agentJournalItemKey(reply))
      expect(JSON.stringify(child)).toContain('Only in the side chat')
      expect(JSON.stringify(journal.snapshot())).not.toContain('Only in the side chat')
      expect(publishTab).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: answer.sessionId, activate: false })
      )
    }
  )
})
