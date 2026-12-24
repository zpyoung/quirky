// An owner's `@@` message that queues behind a busy lead, through the real consult service, chat
// host, journal and handover: whatever the owner does to its card, the replies stay with it.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { queueBatchSelection } from '../../../shared/agent-session-queue-batch'
import { sendAgentTurn } from '../../runtime/orchestration/send-agent-turn'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../agent-session-wire/structured-agent-session-host-test-data'
import {
  createQueuedMessageTestRig,
  eventually,
  QUEUED_RIG_CALLER as CALLER,
  type QueuedMessageTestRig
} from '../agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import { forgetConsultLeadDelivery } from './consult-lead-delivery'
import { createConsultService, type HostConsultService } from './consult-service'
import {
  createConsultRig,
  parkPeerTurn,
  replied,
  type ConsultRig
} from './consult-service.test-support'

const WORDS = '@@fable is this safe?'
const REPLY = 'not safe, the lock is released first'

let chat: QueuedMessageTestRig
let peers: ConsultRig
let service: HostConsultService

vi.mock('./peer-turn-runner', () => ({
  runPeerTurn: (...args: Parameters<ReturnType<typeof parkPeerTurn>>) =>
    parkPeerTurn(() => peers)(...args)
}))

beforeEach(async () => {
  chat = await createQueuedMessageTestRig()
  peers = createConsultRig({
    savedPeers: [
      {
        id: 'fable-id',
        name: 'fable',
        agent: 'claude',
        model: 'claude-fable-5-2',
        effort: null,
        color: null
      }
    ]
  })
  peers.addRecord(SESSION, {})
  peers.ports.now = () => HOST_TEST_NOW
  peers.ports.turns.sendTurn = (send) =>
    sendAgentTurn({ kind: 'structured-session', host: chat.host, ...send })
  service = createConsultService(peers.ports)
})

afterEach(async () => {
  forgetConsultLeadDelivery(SESSION)
  await chat.dispose()
})

async function askPeer(): Promise<void> {
  const asked = await service.ownerSend(
    {
      envelope: {
        sessionId: SESSION,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: 1,
        payloadFingerprint: ''
      },
      leadSessionId: SESSION,
      text: WORDS
    },
    { kind: 'owner' }
  )
  expect(asked).toMatchObject({ ok: true })
  await eventually(() => expect(peers.pendingTurns).toHaveLength(1))
}

async function cards() {
  const history = await chat.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!history.ok) {
    throw new Error('history refused')
  }
  return history.page.queuedMessages ?? []
}

/** The peer replies while the lead works on another message, so the `@@` message is the last card. */
async function queueConsultCard(cardsBefore: readonly string[] = []) {
  await askPeer()
  const working = await chat.workingSend()
  for (const text of cardsBefore) {
    expect(await chat.send(text, 'queue-if-active').result).toMatchObject({ ok: true })
  }
  peers.answer('peer-1', replied(REPLY))
  await eventually(async () => expect(await cards()).toHaveLength(cardsBefore.length + 1))
  const card = (await cards()).at(-1)
  if (!card) {
    throw new Error('the @@ message was not queued')
  }
  expect(card.body.blocks).toEqual([{ type: 'text', text: WORDS }])
  return { working, messageId: card.messageId }
}

/** The text the lead's agent received on its `count`th send. */
async function deliveredText(count: number): Promise<string> {
  await eventually(() => expect(chat.dispatch).toHaveBeenCalledTimes(count))
  const body = chat.dispatch.mock.lastCall?.[0].body
  return (body?.blocks ?? [])
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
}

it('hands an idle lead the replies ahead of the words', async () => {
  await askPeer()
  peers.answer('peer-1', replied(REPLY))
  const text = await deliveredText(1)
  expect(text).toContain(REPLY)
  expect(text.endsWith(WORDS)).toBe(true)
  const sent = chat.dispatch.mock.lastCall?.[0].clientMessageId
  await chat.settleAccepted(sent ?? '', 'consult')
})

it('keeps the replies with a card whose text the owner edited', async () => {
  const { working, messageId } = await queueConsultCard()
  const journal = chat.host.collaboratorsForTests().sessions.get(SESSION)?.journal
  const update = {
    messageId,
    expectedBodyFingerprint: journal?.queuedMessages.get(messageId)?.fingerprint ?? '',
    text: 'Fix it if it is unsafe.'
  }
  expect(
    await chat.host.queuedMessageUpdate(CALLER, {
      envelope: chat.envelope(update, 'agentSession.queuedMessageUpdate', hostTestOperationId()),
      ...update
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  await chat.settleAccepted(working, 'done')
  const text = await deliveredText(2)
  expect(text).toContain(REPLY)
  expect(text.endsWith('Fix it if it is unsafe.')).toBe(true)
})

it('keeps the replies when Send all combines the card behind another', async () => {
  const { working } = await queueConsultCard(['run the tests too'])
  await chat.stop()
  await chat.settleAccepted(working, 'stopped')
  const entries = queueBatchSelection(SESSION, await cards())
  if (!entries) {
    throw new Error('the queue cannot be sent as one')
  }
  expect(
    await chat.host.queuedMessagesSendAll(CALLER, {
      envelope: chat.envelope(
        { entries },
        'agentSession.queuedMessagesSendAll',
        hostTestOperationId()
      ),
      entries
    })
  ).toMatchObject({ ok: true })
  const text = await deliveredText(2)
  expect(text).toContain(REPLY)
  expect(text.indexOf(REPLY)).toBeLessThan(text.indexOf('Queued #1'))
  expect(text.endsWith(`Queued #2\n\n${WORDS}`)).toBe(true)
})

it('drops the replies with a deleted card, so the same words later go out alone', async () => {
  const { working, messageId } = await queueConsultCard()
  expect(await chat.deleteQueued(messageId)).toMatchObject({ ok: true, value: { deleted: true } })
  await chat.settleAccepted(working, 'done')
  expect(await chat.send(WORDS).result).toMatchObject({ ok: true })
  expect(await deliveredText(2)).toBe(WORDS)
})
