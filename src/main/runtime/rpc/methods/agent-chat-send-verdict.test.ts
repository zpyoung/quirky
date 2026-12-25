import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChatAgentSendReceipt } from '../../../../shared/agent-send-wait-contract'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../shared/structured-agent-session-send-mutation'
import {
  createQueuedMessageTestRig,
  eventually,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import { openRigTurnFor } from '../../../native-chat/agent-session-wire/structured-agent-session-queued-rig-turn.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { readAgentChatSendVerdict } from './agent-chat-send-verdict'

let rig: QueuedMessageTestRig
beforeEach(async () => {
  rig = await createQueuedMessageTestRig()
})
afterEach(() => rig.dispose())

async function chatReceipt(id: string, delivery: ChatAgentSendReceipt['delivery']) {
  const journal = await rig.host.conversationJournal(SESSION)
  const receipt: ChatAgentSendReceipt = {
    v: 1,
    kind: 'chat',
    delivery,
    quirkySessionId: SESSION,
    requestId: 'request',
    chat: {
      sessionId: SESSION,
      epoch: journal.cursor().epoch,
      operationId: id,
      fingerprint: agentSessionSendBodyFingerprint(SESSION, hostTestMessage('do the next step'))
    }
  }
  return { journal, receipt, id }
}

async function queuedSend() {
  const earlier = await rig.workingSend()
  const send = rig.send('do the next step', 'queue-if-active')
  expect(await send.result).toMatchObject({ ok: true, value: { queued: { messageId: send.id } } })
  return { earlier, ...(await chatReceipt(send.id, 'admitted_queued')) }
}

/** A send handed over while an earlier message's turn runs, so its row is scoped to that turn. */
async function steeredSend() {
  const earlier = await rig.workingSend()
  await openRigTurnFor(rig, earlier)
  const send = rig.send('do the next step')
  expect(await send.result).toMatchObject({ ok: true })
  await eventually(async () => expect((await rig.submission(send.id))?.handedOverAt).toBeDefined())
  return { earlier, ...(await chatReceipt(send.id, 'admitted_submitted')) }
}

async function finishTurn(messageId: string, outcome: 'success' | 'failure') {
  const fence = rig.store.getRecord(SESSION)?.lease.runtimeFence
  if (fence === undefined) {
    throw new Error('The send fixture has no session record.')
  }
  const journal = await rig.host.conversationJournal(SESSION)
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${messageId}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${messageId}`,
      state: 'completed',
      outcome,
      userItemId: agentJournalSubmissionKey(messageId)
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

describe('waiting for a queued chat send', () => {
  it('ignores an earlier turn and follows the draft’s handoff to its own outcome', async () => {
    const { earlier, journal, receipt, id } = await queuedSend()
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'timed_out',
      stage: 'queued'
    })
    await finishTurn(earlier, 'success')
    await rig.settleAccepted(earlier, 'earlier')
    await eventually(async () => expect(await rig.handoff(id)).toBeDefined())
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'timed_out',
      stage: 'submitted'
    })
    const handoff = await rig.handoffId(id)
    await rig.settleAccepted(handoff, 'handoff')
    await finishTurn(handoff, 'failure')
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'done',
      outcome: 'failure',
      turn: 'own'
    })
  })

  it('does not mistake a deleted draft or replaced journal for a finished turn', async () => {
    const { journal, receipt, id } = await queuedSend()
    await rig.deleteQueued(id)
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'unproven',
      reason: 'removed'
    })
    expect(
      readAgentChatSendVerdict(journal, {
        ...receipt,
        chat: { ...receipt.chat, epoch: 'previous-epoch' }
      })
    ).toEqual({
      status: 'fenced',
      reason: 'context_replaced'
    })
  })
})

describe('waiting for a chat send steered into a running turn', () => {
  it('follows the steer into its own turn when the running turn ends without it', async () => {
    const { earlier, journal, receipt, id } = await steeredSend()
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'timed_out',
      stage: 'turn_running'
    })
    await finishTurn(earlier, 'success')
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'timed_out',
      stage: 'submitted'
    })
    await openRigTurnFor(rig, id)
    await rig.settleAccepted(id, 'steer')
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'timed_out',
      stage: 'turn_running'
    })
    await finishTurn(id, 'failure')
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'done',
      outcome: 'failure',
      turn: 'own'
    })
  })

  it('reports the shared turn once the agent confirms it took the steer', async () => {
    const { earlier, journal, receipt, id } = await steeredSend()
    await finishTurn(earlier, 'success')
    await rig.settleAccepted(id, 'steer')
    expect(readAgentChatSendVerdict(journal, receipt)).toEqual({
      status: 'done',
      outcome: 'success',
      turn: 'shared'
    })
  })
})
