import { expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  outgoingMentionItemIdentity,
  type AgentJournalMentionItem
} from '../../../shared/agent-session-mention-item'
import { formatQuirkySessionAddress } from '../../../shared/quirky-session-address'
import { testQuirkySessionId } from '../../../shared/quirky-session-address-test-fixture'
import {
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import {
  createQueuedMessageTestRig,
  eventually,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import { writeStructuredAgentSessionMention } from '../../native-chat/agent-session-wire/structured-agent-session-mentions'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-registry'
import { registerAgentMentionTerminalSource } from './agent-mention-terminal-source'
import { installAgentMentionDeliveryRecovery } from './agent-mention-delivery-recovery'
import { agentMentionService } from './agent-mention-runtime'

const TARGET = testQuirkySessionId('f529d466-4701-45de-86cb-06bbaa12a51e')
const SENDER = testQuirkySessionId('a9043ea0-df50-4e76-8532-f9d0a7ea9104')
const OTHER = testQuirkySessionId('5de56ed4-06cb-4701-8bb0-ecac8f246cbc')
const PING = 'ping_1800000000000_0011223344556677'
const identity = outgoingMentionItemIdentity(PING)
const key = agentJournalItemKey(identity)
const TEXT = 'Check the queue.'

async function fixture() {
  const rig = await createQueuedMessageTestRig({ restartable: true, sessionId: TARGET })
  setStructuredAgentSessionHost(rig.host)
  let stop = installAgentMentionDeliveryRecovery(rig.host)
  const attach = async (sessionId: string, threadId: string) => {
    await expect(
      rig.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          providerHandle: { kind: 'codex', threadId }
        })
      )
    ).resolves.toMatchObject({ ok: true })
  }
  await attach(SENDER, 'a19fd532-7c11-7a90-b6de-4e1a2c3d5f60')
  const read = (sender = SENDER) => rig.host.readItemBody(sender, key)
  const status = (delivery: string) =>
    eventually(async () => expect(await read()).toMatchObject({ pingId: PING, delivery }))
  const write = async (body: AgentJournalMentionItem, sessionId = SENDER) => {
    await writeStructuredAgentSessionMention({
      store: rig.store,
      sessionId,
      journal: await rig.host.conversationJournal(sessionId),
      identity,
      body
    })
  }
  const queue = async () => {
    await rig.workingSend()
    const sent = await agentMentionService(() => null).send({
      sender: { kind: 'user', sessionId: SENDER },
      to: formatQuirkySessionAddress(TARGET),
      text: TEXT,
      pingId: PING
    })
    expect(sent.delivery).toBe('queued')
    const [card] = await rig.drafts()
    if (!card) {
      throw new Error('ping did not queue')
    }
    return card.messageId
  }
  return {
    rig,
    attachOther: () => attach(OTHER, '5de56ed4-06cb-4701-8bb0-ecac8f246cbd'),
    queue,
    read,
    status,
    write,
    restart: async () => {
      stop()
      await rig.restartHostProcess({ reopenDatabase: true })
      setStructuredAgentSessionHost(rig.host)
      stop = installAgentMentionDeliveryRecovery(rig.host)
      rig.dispatch.mockClear()
      rig.starts.mockClear()
    },
    dispose: async () => {
      stop()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  }
}

function outgoing(): AgentJournalMentionItem {
  return {
    kind: 'mention',
    direction: 'outgoing',
    origin: 'user',
    pingId: PING,
    peer: { handle: 'tide', sessionId: TARGET, terminalHandle: null, agent: 'codex', name: null },
    text: TEXT,
    hop: 0,
    delivery: 'pending'
  }
}

it('observes deletion of the existing cold-reopened card without sending it or touching a lookalike sender', async () => {
  const f = await fixture()
  try {
    const card = await f.queue()
    const sender = await f.read()
    if (sender?.kind !== 'mention' || !sender.structuredDelivery) {
      throw new Error('missing outgoing mention')
    }
    expect(sender.structuredDelivery).toMatchObject({ sessionId: TARGET, kind: 'card', id: card })
    await f.attachOther()
    const other = await f.rig.host.conversationJournal(OTHER)
    const lookalike = {
      ...sender,
      structuredDelivery: { ...sender.structuredDelivery, senderEpoch: other.epoch }
    }
    await f.write(lookalike, OTHER)

    await f.restart()
    expect(await f.rig.drafts()).toMatchObject([{ messageId: card, state: 'waiting' }])
    await f.status('queued')
    await expect(f.rig.deleteQueued(card)).resolves.toMatchObject({ ok: true })
    await f.status('undelivered')
    expect(await f.read()).toEqual({ ...sender, delivery: 'undelivered' })
    expect(await f.read(OTHER)).toEqual(lookalike)
    expect(await f.rig.drafts()).toEqual([])
    expect(await f.rig.handoff(card)).toBeUndefined()
    expect(f.rig.starts).not.toHaveBeenCalled()
    expect(f.rig.dispatch).not.toHaveBeenCalled()
  } finally {
    await f.dispose()
  }
})

it('follows a cold-reopened card through a pending handoff, return, and authoritative acceptance', async () => {
  const f = await fixture()
  try {
    const card = await f.queue()
    await f.restart()
    expect(await f.rig.drafts()).toMatchObject([{ messageId: card, state: 'waiting' }])
    await f.status('queued')
    expect(f.rig.starts).not.toHaveBeenCalled()
    expect(f.rig.dispatch).not.toHaveBeenCalled()

    await expect(f.rig.sendNow(card)).resolves.toMatchObject({ ok: true })
    const first = await f.rig.handoffId(card)
    await f.status('pending')
    await eventually(() => expect(f.rig.dispatch).toHaveBeenCalledTimes(1))
    await f.rig.settleRejected(first, 'recipient refused the handoff')
    await f.status('queued')
    expect(await f.rig.drafts()).toMatchObject([{ messageId: card, state: 'returned' }])

    await expect(f.rig.sendNow(card)).resolves.toMatchObject({ ok: true })
    const second = await f.rig.handoffId(card)
    expect(second).not.toBe(first)
    await f.status('pending')
    await eventually(() => expect(f.rig.dispatch).toHaveBeenCalledTimes(2))
    await f.rig.settleAccepted(second, 'existing-card')
    await f.status('accepted')
    expect(await f.rig.handoff(card)).toMatchObject({
      clientMessageId: second,
      dispatchState: 'accepted',
      queuedMessageId: card
    })
    expect(f.rig.dispatch).toHaveBeenCalledTimes(2)
  } finally {
    await f.dispose()
  }
})

it.each(['accepted', 'unknown'] as const)(
  'projects %s for the exact pre-restart direct submission without replaying it',
  async (state) => {
    const f = await fixture()
    try {
      const target = await f.rig.host.conversationJournal(TARGET)
      const sender = await f.rig.host.conversationJournal(SENDER)
      const { id, result } = f.rig.send(TEXT, undefined, {
        internal: true,
        from: {
          kind: 'agent',
          senders: [
            {
              party: {
                quirkySessionId: SENDER,
                address: formatQuirkySessionAddress(SENDER),
                terminalHandle: null
              },
              name: null
            }
          ],
          orchestration: {
            message: 'ping',
            pingId: PING,
            replyTo: null,
            hop: 0,
            origin: 'user',
            handle: 'neon',
            senderSessionId: SENDER,
            senderEpoch: sender.epoch
          }
        }
      })
      await expect(result).resolves.toMatchObject({ ok: true, value: { clientMessageId: id } })
      await eventually(async () => {
        expect(await f.rig.submission(id)).toMatchObject({
          dispatchState: 'pending',
          handedOverAt: expect.any(Number)
        })
      })
      await f.write({
        ...outgoing(),
        structuredDelivery: {
          sessionId: TARGET,
          kind: 'submission',
          id,
          senderEpoch: sender.epoch,
          targetEpoch: target.epoch
        }
      })
      if (state === 'accepted') {
        await f.rig.settleAccepted(id, 'existing-direct')
      }
      await f.restart()
      expect(await f.rig.submission(id)).toMatchObject({ dispatchState: state })
      await f.status(state)
      expect(
        (await f.rig.host.journalSnapshot(TARGET)).submissions.map((s) => s.clientMessageId)
      ).toEqual([id])
      expect(f.rig.starts).not.toHaveBeenCalled()
      expect(f.rig.dispatch).not.toHaveBeenCalled()
    } finally {
      await f.dispose()
    }
  }
)

it.each(['sender', 'target'] as const)(
  'does not apply the original card verdict across a replaced %s journal epoch',
  async (owner) => {
    const f = await fixture()
    try {
      const card = await f.queue()
      const sent = await f.read()
      if (sent?.kind !== 'mention') {
        throw new Error('missing outgoing mention')
      }
      const sessionId = owner === 'sender' ? SENDER : TARGET
      const journal = await f.rig.host.conversationJournal(sessionId)
      const fence = f.rig.store.getRecord(sessionId)?.lease.runtimeFence
      if (fence === undefined) {
        throw new Error('missing session owner')
      }
      const oldEpoch = journal.epoch
      const replacement = await journal.replaceEpochItems(
        'handle_forked',
        fence,
        owner === 'sender' ? [{ identity, body: sent, ownerFence: fence }] : []
      )
      expect(replacement.epoch).not.toBe(oldEpoch)
      await f.restart()
      expect(await f.rig.drafts()).toMatchObject([{ messageId: card, state: 'waiting' }])
      await expect(f.rig.deleteQueued(card)).resolves.toMatchObject({ ok: true })
      expect((await f.rig.host.conversationJournal(TARGET)).queuedMessages.get(card)?.state).toBe(
        'withdrawn'
      )
      await f.rig.host.conversationJournal(SENDER)
      expect(await f.read()).toEqual(sent)
      expect(f.rig.dispatch).not.toHaveBeenCalled()
    } finally {
      await f.dispose()
    }
  }
)

it('marks an old process’s terminal receipt unknown without contacting even a same-address replacement', async () => {
  const f = await fixture()
  const deliver = vi.fn<() => Promise<'accepted'>>().mockResolvedValue('accepted')
  const unregister = registerAgentMentionTerminalSource({
    list: () => [
      { terminalHandle: 'term_previous', agent: 'codex', name: null, workspaceId: null }
    ],
    deliver
  })
  try {
    const body = outgoing()
    await f.write({
      ...body,
      peer: { ...body.peer, sessionId: null, terminalHandle: 'term_previous' },
      terminalDeliveryOwner: 'previous-process'
    })
    await f.restart()
    await f.status('unknown')
    expect(deliver).not.toHaveBeenCalled()
    expect(f.rig.dispatch).not.toHaveBeenCalled()
  } finally {
    unregister()
    await f.dispose()
  }
})
