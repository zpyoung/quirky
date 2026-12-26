// The sent-recovery gate over a real journal and real records: recovery is
// explicit-only (a new-operation press with a current preview), scoped to the
// exact persisted opener submission and the exact current send, and never
// fires for a live host's own send, recovered doubt, or a landed turn.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import type {
  AgentJournalItemIdentity,
  AgentSessionJournalIdentity
} from '../../../shared/agent-session-journal-types'
import type { HandoffManifest } from '../../../packages/plugin-sdk/handoff'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import {
  closeTestJournalHostDatabases,
  createTrackedJournalOpener,
  openTestJournalHostDatabase
} from '../agent-session-journal/journal-host-database-test-support'
import { digestPayload } from '../agent-session-journal/journal-payload-bounds'
import { ALL_SPENT } from '../check-plan/check-plan-records'
import { createSentFreshStartRecovery } from './fresh-start-delivery'
import { FreshStartRecords } from './fresh-start-records'

const IDENTITY: AgentSessionJournalIdentity = {
  sessionId: 'successor',
  workspaceId: 'ws-1',
  hostId: 'host-1',
  agent: 'codex',
  providerHandle: codexProviderHandle('thread-1')
}
const TURN_IDENTITY: AgentJournalItemIdentity = {
  provider: 'codex',
  threadId: 'thread-1',
  turnId: 'turn-1',
  ordinal: 0
}
const MANIFEST: HandoffManifest = {
  version: 1,
  id: 'manifest-1',
  start: 'new-attempt',
  policy: { requested: 'continue', effective: 'continue', reason: 'test', revision: 1 },
  isolation: { session: 'fresh', workspace: 'same', memory: 'same', gaps: [] },
  input: null,
  checkpoint: null,
  parentAttempt: null,
  inputs: [],
  authority: { permissions: [], approvals: [], authors: [] },
  allowance: {
    attempts: { limit: null, spent: null },
    activeMs: { limit: null, spent: null },
    costUsd: { limit: null, spent: null }
  },
  effects: [],
  audit: { previousAttempts: [], withheld: [] }
}

let root: string
let clock = 1_000
const tick = (): number => {
  clock += 1
  return clock
}
const journals = createTrackedJournalOpener()
const open = () =>
  journals.open({
    identity: IDENTITY,
    stateDirectory: root,
    now: tick,
    mintEpoch: () => `epoch-${clock}`
  })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-fresh-start-delivery-'))
  clock = 1_000
})

afterEach(async () => {
  await journals.closeAll()
  closeTestJournalHostDatabases()
  await rm(root, { recursive: true, force: true })
})

const userMessage = (text: string) => ({
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text }]
})

/** The persisted opener submission, exactly as the successor chat was made with it. */
async function openerJournal(clientMessageId = 'first') {
  const journal = await open()
  await journal.appendSubmission({
    clientMessageId,
    payloadFingerprint: digestPayload('Start fresh on this request.'),
    body: userMessage('Start fresh on this request.'),
    fence: 1
  })
  return journal
}

describe('sent fresh-start recovery gate', () => {
  it('never recovers recovered-unknown doubt, authorized or not', async () => {
    await openerJournal()
    const restarted = await open()
    await restarted.markPendingSubmissionsUnknown(2)
    expect(restarted.submission('first')).toMatchObject({
      dispatchState: 'unknown',
      recovered: true
    })
    const gate = createSentFreshStartRecovery()
    gate.authorize('successor', 'resume-1')
    expect(gate.consume('successor', restarted, 'first', 'resume-1')).toBe(false)
  })

  it('recovers the exact opener once when accepted, turn-less and explicitly authorized', async () => {
    const journal = await openerJournal()
    await journal.resolveDispatch({
      clientMessageId: 'first',
      state: 'accepted',
      providerIdentity: null,
      fence: 1
    })
    const restarted = await open()
    const gate = createSentFreshStartRecovery()
    expect(gate.consume('successor', restarted, 'first', 'resume-1')).toBe(false)
    gate.authorize('successor', 'resume-1')
    expect(gate.consume('successor', restarted, 'first', 'resume-0')).toBe(false)
    expect(gate.consume('successor', restarted, 'first', 'resume-1')).toBe(true)
    expect(gate.consume('successor', restarted, 'first', 'resume-2')).toBe(false)
  })

  it('never recovers a send this host itself marked sent', async () => {
    const journal = await openerJournal()
    await journal.resolveDispatch({
      clientMessageId: 'first',
      state: 'accepted',
      providerIdentity: null,
      fence: 1
    })
    const gate = createSentFreshStartRecovery()
    gate.noteSent('successor')
    gate.authorize('successor', 'resume-1')
    expect(gate.consume('successor', journal, 'first', 'resume-1')).toBe(false)
  })

  it('never recovers after a provider turn landed', async () => {
    const journal = await openerJournal()
    await journal.resolveDispatch({
      clientMessageId: 'first',
      state: 'accepted',
      providerIdentity: null,
      fence: 1
    })
    await journal.appendItem(
      TURN_IDENTITY,
      { kind: 'turn', turnId: 'turn-1', state: 'completed' },
      {
        fence: 1,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    const gate = createSentFreshStartRecovery()
    gate.authorize('successor', 'resume-1')
    expect(gate.consume('successor', journal, 'first', 'resume-1')).toBe(false)
  })

  it('never recovers once a later send was accepted', async () => {
    const journal = await openerJournal()
    await journal.appendSubmission({
      clientMessageId: 'second',
      payloadFingerprint: digestPayload('Go on.'),
      body: userMessage('Go on.'),
      fence: 1
    })
    await journal.resolveDispatch({
      clientMessageId: 'first',
      state: 'accepted',
      providerIdentity: null,
      fence: 1
    })
    await journal.resolveDispatch({
      clientMessageId: 'second',
      state: 'accepted',
      providerIdentity: null,
      fence: 1
    })
    const gate = createSentFreshStartRecovery()
    gate.authorize('successor', 'resume-1')
    expect(gate.consume('successor', journal, 'first', 'resume-1')).toBe(false)
  })

  it('authorizes only a new operation with a current preview, through records', async () => {
    const journal = await openerJournal()
    await journal.resolveDispatch({
      clientMessageId: 'first',
      state: 'accepted',
      providerIdentity: null,
      fence: 1
    })
    const first = new FreshStartRecords(() => openTestJournalHostDatabase(root))
    first.begin({
      parentId: 'parent',
      requestId: 'request',
      operationId: 'press-1',
      successorId: 'successor',
      messageId: 'first',
      approval: {
        words: [{ id: 'request', kind: 'request', text: 'Fix the timeout.' }],
        olderMessages: 0,
        files: [],
        missing: [],
        changed: [],
        facts: [],
        claimed: [],
        passed: [],
        failures: {},
        input: null,
        spent: ALL_SPENT,
        attempts: ['parent']
      }
    })
    first.markStarted('successor')
    first.markSent('successor', MANIFEST)
    // A restarted host is a new records instance over the same database.
    const restarted = new FreshStartRecords(
      () => openTestJournalHostDatabase(root),
      () => journal
    )
    const stored = restarted.ofSuccessor('successor')
    expect(stored?.state).toBe('sent')
    if (!stored) {
      throw new Error('missing stored fresh start')
    }
    await restarted.authorizeRecovery(stored, 'press-1', true, undefined, async () => ({
      session: { journal }
    }))
    expect(restarted.sentRecovery(stored, 'resume-1')).toBe('blocked')
    await restarted.authorizeRecovery(stored, 'press-2', false, 'resume-1', async () => ({
      session: { journal }
    }))
    expect(restarted.sentRecovery(stored, 'resume-1')).toBe('blocked')
    await restarted.authorizeRecovery(stored, 'press-2', true, 'resume-1', async () => ({
      session: { journal }
    }))
    expect(restarted.sentRecovery(stored, 'resume-1')).toBe('recovering')
    expect(restarted.sentRecovery(stored, 'resume-1')).toBe('blocked')
    expect(restarted.ofSuccessor('successor')?.state).toBe('sent')
  })
})
