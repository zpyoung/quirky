import '../unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session-journal-item-key'
import {
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../../shared/protocol-version'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestDrawnRowIds,
  hostTestMessage,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import {
  createQueuedMessageTestRig,
  eventually,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import { RpcDispatcher } from '../dispatcher'
import { STRUCTURED_AGENT_SESSION_METHODS } from './structured-agent-session'

let rig: QueuedMessageTestRig
let dispatcher: RpcDispatcher

beforeEach(async () => {
  rig = await createQueuedMessageTestRig()
  setStructuredAgentSessionHost(rig.host)
  dispatcher = new RpcDispatcher({
    runtime: new QuirkyRuntimeService(),
    methods: STRUCTURED_AGENT_SESSION_METHODS
  })
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

function request(
  text: string,
  clientOperationId = hostTestOperationId(),
  delivery?: 'queue-if-active',
  options?: { model: string }
) {
  const fields = {
    body: hostTestMessage(text),
    ...(delivery ? { delivery } : {}),
    ...(options ? { options } : {})
  }
  return { ...fields, envelope: rig.envelope(fields, 'agentSession.send', clientOperationId) }
}

async function send(params: ReturnType<typeof request>, signal?: AbortSignal) {
  const replies: unknown[] = []
  await dispatcher.dispatchStreaming(
    { id: 'send', authToken: 'token', method: 'agentSession.send', params, publicContract: 1 },
    (raw) => {
      if (!signal?.aborted) {
        replies.push(JSON.parse(raw))
      }
    },
    {
      clientId: 'client-1',
      clientKind: 'runtime',
      clientCapabilities: [
        STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
        AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY
      ],
      ...(signal ? { signal } : {})
    }
  )
  return replies[0]
}

async function writeTurn(
  turnId: string,
  clientMessageId: string,
  state: 'running' | 'completed',
  agentId?: string
) {
  const identity = { provider: 'codex', threadId: THREAD, turnId, ordinal: 1 } as const
  rig.providerEvents().appendItem(
    identity,
    {
      kind: 'turn',
      turnId,
      userItemId: agentJournalSubmissionKey(clientMessageId),
      state,
      ...(state === 'completed' ? { outcome: 'success', completedAt: NOW } : {})
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE, ...(agentId ? { agentId } : {}) }
  )
  await rig.host.flushStreamedEvents(SESSION)
  return agentJournalItemKey(identity)
}

it('replays after a lost reply, leaves a waiting send separate, then returns its own turn in display order', async () => {
  const first = request('first input')
  const firstId = first.envelope.clientOperationId
  const disconnected = new AbortController()
  const lost = send(first, disconnected.signal)
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(1))
  disconnected.abort()
  await expect(lost).resolves.toBeUndefined()

  const replay = send(first)
  await writeTurn('wrong-child-turn', firstId, 'completed', 'child-agent')
  const firstTurn = await writeTurn('turn-first', firstId, 'running')
  await rig.settleAccepted(firstId, 'first')
  await expect(replay).resolves.toMatchObject({
    ok: true,
    result: {
      replayed: true,
      value: {
        clientMessageId: firstId,
        turnId: 'turn-first',
        turnItemId: firstTurn,
        queuedMessageId: null
      }
    }
  })

  // A different captured model needs a new turn; Codex could otherwise steer this into the first.
  const options = { model: 'model-next' }
  const next = request('next input', hostTestOperationId(), undefined, options)
  const nextId = next.envelope.clientOperationId
  await expect(send(next)).resolves.toMatchObject({
    result: { value: { clientMessageId: nextId, turnId: null, queuedMessageId: nextId } }
  })
  await expect(send(next)).resolves.toMatchObject({
    result: { replayed: true, value: { turnId: null, queuedMessageId: nextId } }
  })
  await expect(send(request('different input', nextId, undefined, options))).resolves.toMatchObject(
    {
      result: { ok: false, refusal: { code: 'agent_session_operation_conflict' } }
    }
  )
  expect(rig.dispatch).toHaveBeenCalledTimes(1)

  const assistant = {
    provider: 'codex',
    threadId: THREAD,
    turnId: 'turn-first',
    ordinal: 2
  } as const
  rig
    .providerEvents()
    .appendItem(
      assistant,
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'first output' }] },
      { turnScope: { kind: 'turn', turnItemId: firstTurn } }
    )
  await writeTurn('turn-first', firstId, 'completed')
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  const nextTurn = await writeTurn('turn-next', nextId, 'running')
  await rig.settleAccepted(nextId, 'next')

  await expect(send(next)).resolves.toMatchObject({
    result: {
      replayed: true,
      value: {
        clientMessageId: nextId,
        turnId: 'turn-next',
        turnItemId: nextTurn,
        queuedMessageId: null
      }
    }
  })
  expect(rig.dispatch.mock.calls.map(([input]) => input.clientMessageId)).toEqual([firstId, nextId])
  expect(hostTestDrawnRowIds(await rig.host.journalSnapshot(SESSION), [])).toEqual([
    agentJournalSubmissionKey(firstId),
    agentJournalItemKey(assistant),
    agentJournalSubmissionKey(nextId)
  ])
})

it('keeps a draft receipt stable after an edited handoff opens a different send', async () => {
  const first = await rig.workingSend()
  await writeTurn('turn-first', first, 'running')
  await rig.settleAccepted(first, 'first')
  const draft = request('explicit draft', hostTestOperationId(), 'queue-if-active')
  const id = draft.envelope.clientOperationId

  await expect(send(draft)).resolves.toMatchObject({
    result: {
      value: {
        clientMessageId: id,
        turnId: null,
        queuedMessageId: id,
        queued: { messageId: id, state: 'waiting' }
      }
    }
  })
  const expectedBodyFingerprint = rig.host
    .collaboratorsForTests()
    .sessions.get(SESSION)
    ?.journal.queuedMessages.get(id)?.fingerprint
  if (!expectedBodyFingerprint) {
    throw new Error('expected a draft on the running chat')
  }
  const edit = { messageId: id, expectedBodyFingerprint, text: 'edited draft' }
  await expect(
    rig.host.queuedMessageUpdate(
      { callerKey: 'client-1' },
      {
        ...edit,
        envelope: rig.envelope(edit, 'agentSession.queuedMessageUpdate', hostTestOperationId())
      }
    )
  ).resolves.toMatchObject({ ok: true, value: { status: 'updated' } })
  await writeTurn('turn-first', first, 'completed')
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  const handoffId = await rig.handoffId(id)
  expect(handoffId).not.toBe(id)
  await writeTurn('turn-draft', handoffId, 'running')
  await rig.settleAccepted(handoffId, 'draft')

  await expect(send(draft)).resolves.toMatchObject({
    result: {
      replayed: true,
      value: { clientMessageId: id, queuedMessageId: id, turnId: null }
    }
  })
  expect(rig.dispatch.mock.calls.map(([input]) => input.clientMessageId)).toEqual([
    first,
    handoffId
  ])
  expect(rig.dispatch.mock.calls.at(-1)?.[0].body.blocks).toEqual([
    { type: 'text', text: 'edited draft' }
  ])
})
