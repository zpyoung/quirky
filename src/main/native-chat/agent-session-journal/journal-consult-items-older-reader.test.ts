// An older build reading a lead chat straight from disk: its body schema has no consult arms, so
// peer cards, debate rounds and Open markers take the unknown-kind path. The chat must open
// writable with every row kept, as a build from before consults would see it.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_ITEM_BODY_KINDS } from '../../../shared/agent-session-journal-schemas'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  AGENT_SESSION_JOURNAL_SCHEMA_VERSION,
  type AgentSessionJournalIdentity
} from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import {
  CONSULT_ITEM_KINDS,
  debateRoundIdentity,
  openPointIdentity,
  peerCardIdentity,
  type AgentJournalDebateRoundItem,
  type AgentJournalOpenPointItem,
  type AgentJournalPeerCardItem
} from '../../../shared/consult/consult-journal-items'
import type * as ConsultJournalItems from '../../../shared/consult/consult-journal-items'
import {
  closeTestJournalHostDatabase,
  createTrackedJournalOpener,
  insertTestJournalRowJson,
  liveTestJournalRows,
  openTestJournalHostDatabase
} from './journal-host-database-test-support'

vi.mock('../../../shared/consult/consult-journal-items', async (importOriginal) => ({
  ...(await importOriginal<typeof ConsultJournalItems>()),
  CONSULT_ITEM_ARMS: []
}))

const IDENTITY: AgentSessionJournalIdentity = {
  sessionId: 'lead-with-consults',
  workspaceId: 'ws-1',
  hostId: 'host-1',
  agent: 'codex',
  providerHandle: codexProviderHandle('thread-1')
}
const SCOPE = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }

const PEER_CARD = {
  kind: 'peer-card',
  consultId: 'consult-1',
  peerSessionId: 'peer-1',
  peerKey: 'saved:neon-id',
  peer: {
    name: 'neon',
    agent: 'omp',
    model: 'neon-2',
    effort: null,
    color: 'peer-1',
    harnessVersion: '1.4.0'
  },
  askedBy: 'lead',
  brief: 'is a per-worktree cache right?',
  debate: { debateId: 'debate-1', round: 1, check: false },
  state: 'replied',
  activity: null,
  reply: 'yes, keyed by worktree path',
  failure: null,
  usage: { inputTokens: 10, outputTokens: 5, costUsd: null },
  modelChangedFrom: null,
  startedAt: 4_000,
  finishedAt: 4_500
} satisfies AgentJournalPeerCardItem

const DEBATE_ROUND = {
  kind: 'debate-round',
  debateId: 'debate-1',
  peerName: 'neon',
  topic: 'is a per-worktree cache right?',
  round: 1,
  rounds: 1,
  state: 'finished',
  summaryItemId: null,
  decision: { state: 'available', decisionId: null, reason: null }
} satisfies AgentJournalDebateRoundItem

const OPEN_POINT = {
  kind: 'open-point',
  openPointId: 'open-1',
  peerName: 'neon',
  text: 'the watcher is per repo',
  source: 'debate-check',
  sourceItemId: null,
  state: 'open',
  resolvedAt: null,
  deliveredToLead: false
} satisfies AgentJournalOpenPointItem

const CONSULT_ROWS = [
  [agentJournalItemKey(peerCardIdentity('consult-1', 'saved:neon-id')), PEER_CARD],
  [agentJournalItemKey(debateRoundIdentity('debate-1', 1)), DEBATE_ROUND],
  [agentJournalItemKey(openPointIdentity('open-1')), OPEN_POINT]
] as const

let root: string
const journals = createTrackedJournalOpener()

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-journal-consult-older-'))
})

afterEach(async () => {
  await journals.closeAll()
  await rm(root, { recursive: true, force: true })
})

function open() {
  return journals.open({ identity: IDENTITY, stateDirectory: root })
}

function stored(): { seq: number; rowJson: string }[] {
  return liveTestJournalRows(openTestJournalHostDatabase(root).db, IDENTITY.sessionId).map(
    (row) => ({ seq: row.seq, rowJson: row.rowJson })
  )
}

function itemRow(epoch: string, seq: number, itemId: string, body: object): string {
  return JSON.stringify({
    v: AGENT_SESSION_JOURNAL_SCHEMA_VERSION,
    seq,
    epoch,
    fence: 1,
    ts: 5_000,
    kind: 'item',
    itemId,
    revision: 1,
    body
  })
}

/** A message, the three consult rows a newer build wrote, then one more message: closed, so the
 *  next open replays all of it. */
async function journalWithConsultRows() {
  const first = await open()
  await first.appendItem(
    { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: 0 },
    { kind: 'status', text: 'before' },
    SCOPE
  )
  const epoch = first.epoch
  let seq = first.cursor().sequence
  await journals.closeAll()
  const { db } = openTestJournalHostDatabase(root)
  for (const [itemId, body] of [
    ...CONSULT_ROWS,
    ['codex:thread-1:turn-1:9', { kind: 'status', text: 'after' }] as const
  ]) {
    seq += 1
    insertTestJournalRowJson(db, IDENTITY.sessionId, seq, itemRow(epoch, seq, itemId, body), 5_000)
  }
  closeTestJournalHostDatabase(root)
  return stored()
}

describe('a chat with consult items, opened by a build that knows no consult kinds (SC-37)', () => {
  it('reads the consult bodies as kinds it does not know', async () => {
    const { CONSULT_ITEM_ARMS } = await vi.importActual<typeof ConsultJournalItems>(
      '../../../shared/consult/consult-journal-items'
    )
    const newer = z.discriminatedUnion('kind', [...CONSULT_ITEM_ARMS])
    for (const [, body] of CONSULT_ROWS) {
      expect(newer.safeParse(body).success).toBe(true)
    }
    for (const kind of CONSULT_ITEM_KINDS) {
      expect(AGENT_JOURNAL_ITEM_BODY_KINDS.has(kind)).toBe(false)
    }
  })

  it('opens writable, keeps every consult item, and leaves the stored rows as they were', async () => {
    const written = await journalWithConsultRows()

    const journal = await open()
    const itemIds = journal.snapshot().items.map((item) => item.itemId)
    for (const [itemId] of CONSULT_ROWS) {
      expect(itemIds).toContain(itemId)
    }
    expect(itemIds).toContain('codex:thread-1:turn-1:9')
    await journal.appendItem(
      { provider: 'codex', threadId: 'thread-1', turnId: 'turn-2', ordinal: 0 },
      { kind: 'status', text: 'taken' },
      SCOPE
    )
    await journals.closeAll()

    expect(stored().slice(0, written.length)).toEqual(written)
    expect(stored()).toHaveLength(written.length + 1)
  })
})
