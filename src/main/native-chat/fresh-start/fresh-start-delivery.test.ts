// The sent-recovery gate over a real journal: recovery is explicit-only, scoped
// to the exact persisted opener submission, and never fires for a live host's
// own send or after any later accepted send.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import type {
  AgentJournalItemIdentity,
  AgentSessionJournalIdentity
} from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../agent-session-journal/journal-host-database-test-support'
import { digestPayload } from '../agent-session-journal/journal-payload-bounds'
import { createSentFreshStartRecovery } from './fresh-start-delivery'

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
  await rm(root, { recursive: true, force: true })
})

/** The persisted opener submission, exactly as the successor chat was made with it. */
async function openerJournal() {
  const journal = await open()
  await journal.appendSubmission({
    clientMessageId: 'first',
    payloadFingerprint: digestPayload('Start fresh on this request.'),
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Start fresh on this request.' }]
    },
    fence: 1
  })
  return journal
}

describe('sent fresh-start recovery gate', () => {
  it('recovers the exact opener once when a prior host died mid-dispatch', async () => {
    await openerJournal()
    const restarted = await open()
    await restarted.markPendingSubmissionsUnknown(2)
    expect(restarted.submission('first')).toMatchObject({
      dispatchState: 'unknown',
      recovered: true
    })
    const gate = createSentFreshStartRecovery()
    expect(gate.consume('successor', restarted, 'first')).toBe(false)
    gate.authorize('successor')
    expect(gate.consume('successor', restarted, 'first')).toBe(true)
    expect(gate.consume('successor', restarted, 'first')).toBe(false)
  })

  it('recovers an accepted opener with no turn after a restart, if authorized', async () => {
    const journal = await openerJournal()
    await journal.resolveDispatch({
      clientMessageId: 'first',
      state: 'accepted',
      providerIdentity: null,
      fence: 1
    })
    const restarted = await open()
    const gate = createSentFreshStartRecovery()
    gate.authorize('successor')
    expect(gate.consume('successor', restarted, 'first')).toBe(true)
  })

  it('never recovers a send this host itself marked sent', async () => {
    await openerJournal()
    const restarted = await open()
    await restarted.markPendingSubmissionsUnknown(2)
    const gate = createSentFreshStartRecovery()
    gate.noteSent('successor')
    gate.authorize('successor')
    expect(gate.consume('successor', restarted, 'first')).toBe(false)
  })

  it('never recovers after a provider turn landed', async () => {
    const journal = await openerJournal()
    await journal.appendItem(
      TURN_IDENTITY,
      { kind: 'turn', turnId: 'turn-1', state: 'completed' },
      {
        fence: 1,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    const gate = createSentFreshStartRecovery()
    gate.authorize('successor')
    expect(gate.consume('successor', journal, 'first')).toBe(false)
  })

  it('never recovers once a later send was accepted', async () => {
    const journal = await openerJournal()
    await journal.appendSubmission({
      clientMessageId: 'second',
      payloadFingerprint: digestPayload('Go on.'),
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Go on.' }] },
      fence: 1
    })
    await journal.resolveDispatch({
      clientMessageId: 'second',
      state: 'accepted',
      providerIdentity: null,
      fence: 1
    })
    const restarted = await open()
    await restarted.markPendingSubmissionsUnknown(2)
    const gate = createSentFreshStartRecovery()
    gate.authorize('successor')
    expect(gate.consume('successor', restarted, 'first')).toBe(false)
  })
})
