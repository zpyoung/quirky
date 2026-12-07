// A /compact on a lead with consults runs in the lead's provider only: the journal's peer cards and
// Open markers stay as they were, and the peer's session record is not touched.

import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import {
  openPointIdentity,
  peerCardIdentity,
  type AgentJournalOpenPointItem,
  type AgentJournalPeerCardItem
} from '../../../shared/consult/consult-journal-items'
import type { AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import {
  createQueuedMessageTestRig,
  eventually,
  QUEUED_RIG_CALLER as CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as LEAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data'

const PEER = 'peer-session'

const PEER_OF: AgentSessionPeerOf = {
  leadSessionId: LEAD,
  peerKey: 'saved:neon-id',
  peer: {
    name: 'neon',
    agent: 'claude',
    model: 'claude-fable-5-2',
    effort: null,
    color: 'peer-1',
    harnessVersion: null
  },
  lastContextItemId: null,
  retiredAt: null
}

const PEER_CARD: AgentJournalPeerCardItem = {
  kind: 'peer-card',
  consultId: 'consult-1',
  peerSessionId: PEER,
  peerKey: PEER_OF.peerKey,
  peer: PEER_OF.peer,
  askedBy: 'lead',
  brief: 'is moving the flag inside the lock enough?',
  debate: null,
  state: 'replied',
  activity: null,
  reply: 'no, the reader also needs it',
  failure: null,
  usage: { inputTokens: 10, outputTokens: 5, costUsd: null },
  modelChangedFrom: null,
  startedAt: NOW,
  finishedAt: NOW
}

const OPEN_POINT: AgentJournalOpenPointItem = {
  kind: 'open-point',
  openPointId: 'open-1',
  peerName: 'neon',
  text: 'the reader also needs the lock',
  source: 'lead',
  sourceItemId: agentJournalItemKey(peerCardIdentity('consult-1', PEER_OF.peerKey)),
  state: 'open',
  resolvedAt: null,
  deliveredToLead: false
}

let rig: QueuedMessageTestRig

beforeEach(async () => {
  rig = await createQueuedMessageTestRig()
})

afterEach(() => rig.dispose())

async function seedConsult(): Promise<void> {
  const journal = rig.host.collaboratorsForTests().sessions.get(LEAD)!.journal
  const scope = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  await journal.appendItem(peerCardIdentity('consult-1', PEER_OF.peerKey), PEER_CARD, scope)
  await journal.appendItem(openPointIdentity('open-1'), OPEN_POINT, scope)
  const accountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' } as const
  await rig.store.founding.commit({
    sessionId: PEER,
    location: rig.store.getRecord(LEAD)!.location,
    provider: 'claude',
    accountHome,
    expectedFence: null,
    spawnToken: 'spawn-peer',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: CALLER.callerKey,
      operationId: hostTestOperationId(),
      fingerprint: 'fp'
    },
    now: NOW,
    foundingSeed: { accountHome, peerOf: PEER_OF }
  })
}

async function consultItems() {
  return (await rig.host.journalSnapshot(LEAD)).items.filter(
    (item) => item.body.kind === 'peer-card' || item.body.kind === 'open-point'
  )
}

it('compacts the lead with its peer cards, Open markers and peer session left intact (SC-40)', async () => {
  await seedConsult()
  const items = await consultItems()
  expect(items.map((item) => item.body)).toEqual([PEER_CARD, OPEN_POINT])
  const peerRecord = rig.store.getRecord(PEER)
  expect(peerRecord?.peerOf).toEqual(PEER_OF)

  const fields = { command: 'compact' as const }
  expect(
    await rig.host.conversationCommand(CALLER, {
      envelope: rig.envelope(fields, 'agentSession.conversationCommand', hostTestOperationId()),
      ...fields
    })
  ).toMatchObject({ ok: true, value: { command: 'compact' } })
  await eventually(() => expect(rig.compact).toHaveBeenCalledOnce())
  const { command } = rig.compact.mock.calls[0]![0]
  rig.finishCompact()
  await eventually(async () =>
    expect(
      (await rig.host.journalSnapshot(LEAD)).items.find(
        (item) => item.itemId === agentJournalItemKey(command.identity)
      )?.body
    ).toMatchObject({ state: 'completed', outcome: 'success' })
  )

  expect(await consultItems()).toEqual(items)
  expect(rig.store.getRecord(PEER)).toEqual(peerRecord)
  expect(rig.closeSession).not.toHaveBeenCalled()
})
