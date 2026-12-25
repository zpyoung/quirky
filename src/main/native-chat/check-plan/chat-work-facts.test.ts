import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session-journal-types'
import { chatReviewNoticeBody, type ChatReviewNotice } from '../../../shared/native-chat-review'
import { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import { rememberHarnessStart } from '../../pi/harness-bridge/harness-start-record'
import {
  createTrackedJournalOpener,
  openTestJournalHostDatabase
} from '../agent-session-journal/journal-host-database-test-support'
import { CHAT, review } from './check-plan-chat-test-support'
import { CheckPlanRecords, type StoredClaim } from './check-plan-records'
import { createChatWorkFacts } from './chat-work-facts'

const journals = createTrackedJournalOpener()
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'chat-work-facts-'))
})
afterEach(async () => {
  await journals.closeAll()
  rmSync(root, { recursive: true, force: true })
})

function openFacts() {
  const database = () => openTestJournalHostDatabase(root)
  const records = new CheckPlanRecords(database)
  const harness = new HarnessBridgeRecords(database)
  return { records, harness, facts: createChatWorkFacts(database, { records }, harness) }
}

const claim = (id: string): StoredClaim => ({
  id,
  at: 1,
  input: { kind: 'git-worktree', id: 'tree-1' },
  requirements: { coverage: 'none', revision: null },
  reported: [],
  standings: [{ item: 'check:unit', status: 'passed', reason: null }]
})

async function openChat() {
  const journal = await journals.open({
    identity: {
      sessionId: CHAT,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'pi',
      providerHandle: { transport: 'pi-rpc', agent: 'pi', nativeId: 'pi-1' }
    },
    stateDirectory: root,
    now: () => 1000
  })
  const append = (name: string, body: AgentJournalItemBody) =>
    journal.appendItem({ provider: 'quirky', clientMessageId: name }, body, {
      fence: 1,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
  return {
    say: (name: string, notice: ChatReviewNotice) => append(name, chatReviewNoticeBody(notice)),
    moveTo: (toSegmentId: string, fromSegmentId: string, state: 'pending' | 'sent' = 'pending') =>
      append(toSegmentId, {
        kind: 'switch',
        fromAgent: 'pi',
        toAgent: 'codex',
        fromSegmentId,
        toSegmentId,
        resumed: false,
        permission: null,
        origin: 'switch',
        handoff:
          state === 'pending'
            ? { state }
            : {
                state,
                kind: 'full',
                text: { head: '', byteLength: 0, digest: '0'.repeat(64), truncated: false },
                turnsIncluded: 1,
                turnsTotal: 1,
                tokens: 1,
                transcriptPath: null
              }
      }),
    turn: (turnId: string, state: 'running' | 'completed') =>
      append(turnId, { kind: 'turn', turnId, state })
  }
}

it('reads what the records say of a chat, and its revision moves with each of them', async () => {
  const { records, harness, facts } = openFacts()
  const { say, turn } = await openChat()
  const seen = [facts.revision(CHAT)]
  const moved = () => {
    const revision = facts.revision(CHAT)
    expect(seen).not.toContain(revision)
    seen.push(revision)
  }
  records.saveClaim(CHAT, claim('turn:1'), [])
  moved()
  records.addClaimUpdates(CHAT, 'turn:1', [
    {
      item: 'check:unit',
      from: 'passed',
      to: 'failed',
      reason: null,
      at: 2,
      evidence: [],
      input: { kind: 'git-worktree', id: 'tree-1' }
    }
  ])
  moved()
  await say('opened', { kind: 'opened', review: review(), title: 'A private title' })
  moved()
  await say('checks', {
    kind: 'checks',
    review: review(),
    head: 'c'.repeat(40),
    verdict: 'failed'
  })
  moved()
  await turn('turn-1', 'running')
  expect(facts.of(CHAT)?.turnEnds).toEqual([])
  await turn('turn-1', 'completed')
  moved()
  const plan = { build: null, standings: () => [] }
  rememberHarnessStart(harness, CHAT, 'pi-1', plan, false)
  moved()
  rememberHarnessStart(harness, CHAT, 'pi-1', plan, false)
  expect(facts.revision(CHAT)).toBe(seen.at(-1))

  expect(facts.of(CHAT)).toMatchObject({
    claims: {
      kept: 1,
      isWhole: true,
      first: { claim: { id: 'turn:1' }, updates: [{ to: 'failed', input: { id: 'tree-1' } }] },
      newest: { claim: { id: 'turn:1' } }
    },
    corrections: [],
    starts: [{ attempt: 'pi-1', configuration: { harness: 'pi-bolt', modules: [] } }],
    reviews: [
      { kind: 'opened', review: { number: 7 } },
      { kind: 'checks', verdict: 'failed' }
    ],
    turnEnds: [{ at: 1000, segmentId: null }]
  })
})

it('says which agent’s part of the chat a turn was in, also once a handoff was sent', async () => {
  const { facts } = openFacts()
  const { turn, moveTo } = await openChat()
  for (const state of ['running', 'completed'] as const) {
    await turn('turn-1', state)
  }
  await moveTo('seg_2', 'seg_1')
  await turn('turn-2', 'running')
  await moveTo('seg_2', 'seg_1', 'sent')
  await turn('turn-2', 'completed')
  await moveTo('seg_1', 'seg_2')
  for (const state of ['running', 'completed'] as const) {
    await turn('turn-3', state)
  }
  expect(facts.of(CHAT)?.turnEnds.map(({ segmentId }) => segmentId)).toEqual([
    'seg_1',
    'seg_2',
    'seg_1'
  ])
})

it('does not call the oldest claim it still has the first one, once older ones were dropped', () => {
  const { records, facts } = openFacts()
  for (let at = 0; at < 51; at += 1) {
    records.saveClaim(CHAT, claim(`turn:${at}`), [])
  }
  expect(facts.of(CHAT)?.claims).toMatchObject({
    kept: 50,
    isWhole: false,
    newest: { claim: { id: 'turn:50' } }
  })
})
