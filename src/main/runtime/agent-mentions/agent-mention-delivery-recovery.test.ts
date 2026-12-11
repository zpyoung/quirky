import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  outgoingMentionItemIdentity,
  type AgentJournalMentionItem
} from '../../../shared/agent-session-mention-item'
import { formatQuirkySessionAddress } from '../../../shared/quirky-session-address'
import { testQuirkySessionId } from '../../../shared/quirky-session-address-test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import {
  createQueuedMessageTestRig,
  eventually,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import { writeStructuredAgentSessionMention } from '../../native-chat/agent-session-wire/structured-agent-session-mentions'
import { installAgentMentionDeliveryRecovery } from './agent-mention-delivery-recovery'

const PING = 'ping_abcdefgh'
const identity = outgoingMentionItemIdentity(PING)
const key = agentJournalItemKey(identity)

function outgoing(
  peer: AgentJournalMentionItem['peer'],
  delivery: AgentJournalMentionItem['delivery']
): AgentJournalMentionItem {
  return {
    kind: 'mention',
    direction: 'outgoing',
    origin: 'user',
    pingId: PING,
    peer,
    text: 'Check the queue.',
    hop: 1,
    delivery
  }
}

it('settles the sender’s persisted row when a restored queued card is deleted', async () => {
  const rig = await createQueuedMessageTestRig({ restartable: true })
  const origin = testQuirkySessionId('a9043ea0-df50-4e76-8532-f9d0a7ea9104')
  try {
    await expect(
      rig.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId: origin,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          providerHandle: { kind: 'codex', threadId: 'a19fd532-7c11-7a90-b6de-4e1a2c3d5f60' }
        })
      )
    ).resolves.toMatchObject({ ok: true })
    await rig.workingSend()
    await expect(
      rig.send('Check the queue.', 'queue-if-active', {
        internal: true,
        from: {
          kind: 'agent',
          senders: [
            {
              party: {
                quirkySessionId: origin,
                address: formatQuirkySessionAddress(origin),
                terminalHandle: null
              },
              name: null
            }
          ],
          orchestration: {
            message: 'ping',
            pingId: PING,
            replyTo: null,
            hop: 1,
            origin: 'user',
            handle: 'neon'
          }
        }
      }).result
    ).resolves.toMatchObject({ ok: true })
    const [draft] = await rig.drafts()
    expect(draft).toBeDefined()
    await writeStructuredAgentSessionMention({
      store: rig.store,
      sessionId: origin,
      journal: await rig.host.conversationJournal(origin),
      identity,
      body: outgoing(
        {
          handle: 'tide',
          sessionId: HOST_TEST_SESSION,
          terminalHandle: null,
          agent: 'codex',
          name: null
        },
        'queued'
      )
    })

    await rig.restartHostProcess()
    const stop = installAgentMentionDeliveryRecovery(rig.host)
    try {
      await expect(rig.deleteQueued(draft!.messageId)).resolves.toMatchObject({ ok: true })
      await eventually(async () => {
        expect(await rig.host.readItemBody(origin, key)).toMatchObject({ delivery: 'undelivered' })
      })
    } finally {
      stop()
    }
  } finally {
    await rig.dispose()
  }
})

it('marks a held PTY ping from a stopped host as unconfirmed instead of resending it', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    const body = outgoing(
      {
        handle: 'tide',
        sessionId: null,
        terminalHandle: 'term_previous',
        agent: 'codex',
        name: null
      },
      'pending'
    )
    await writeStructuredAgentSessionMention({
      store: rig.store,
      sessionId: HOST_TEST_SESSION,
      journal: await rig.host.conversationJournal(HOST_TEST_SESSION),
      identity,
      body: { ...body, terminalDeliveryOwner: 'previous-process' }
    })
    await rig.restartHostProcess()
    const stop = installAgentMentionDeliveryRecovery(rig.host)
    try {
      await rig.host.conversationJournal(HOST_TEST_SESSION)
      await eventually(async () => {
        expect(await rig.host.readItemBody(HOST_TEST_SESSION, key)).toMatchObject({
          delivery: 'unknown'
        })
      })
    } finally {
      stop()
    }
  } finally {
    await rig.dispose()
  }
})
