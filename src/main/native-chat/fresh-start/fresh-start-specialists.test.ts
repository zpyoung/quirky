// What a fresh start does with the agents that work for the chat it replaces, on the real host. Only
// they and the runtime that makes the new chat are doubles.

import { cp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import type { AgentChildWorkView } from '../../../shared/agent-status-child-work-view'
import { openTestAgentSessionRecordStore } from '../../runtime/agent-session-record-store-test-harness'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import { claudeAndCodexDeclared } from '../agent-session-wire/structured-agent-session-adapter-router-test-support'
import { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../agent-session-wire/structured-agent-session-host-test-data'
import {
  adapter,
  attachParams,
  CALLER,
  envelope,
  hostTestState,
  replaceHostTestState,
  serveHostTestChildWork
} from '../agent-session-wire/structured-agent-session-host-test-harness'
import { childRecord } from '../agent-session-wire/structured-agent-session-restart-resume-test-harness'

let host: StructuredAgentSessionHost
let children: AgentChildWorkView[]

beforeEach(async () => {
  const state = hostTestState()
  ;({ host } = state)
  children = []
  serveHostTestChildWork(() => children)
  const workspace = join(state.root, 'workspace')
  await mkdir(workspace)
  host.deps.resolveWorkspacePath = async () => workspace
  host.deps.adapter.contextStanding = () => ({ state: 'on' })
  const location = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'folder-1',
    workspaceKind: 'folder'
  } as const
  expect(await host.attach(CALLER, attachParams({ location }))).toMatchObject({ ok: true })
  const journal = await host.conversationJournal(SESSION)
  const write = (id: string, body: AgentJournalItemBody) =>
    journal.appendItem({ provider: 'quirky', clientMessageId: id }, body, {
      fence: 1,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
  await write('asked', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Fix the timeout.' }]
  })
  await write(
    'turn',
    agentJournalTurnBody({
      turnId: 'turn',
      state: 'completed',
      userItemId: agentJournalSubmissionKey('asked'),
      startedAt: 0,
      completedAt: 1
    })
  )
})

it('makes no new chat before everyone who works for the old one is proven gone', async () => {
  let areGone = false
  const carried: unknown[] = []
  host.consultLifecycle = {
    beforeRewind: vi.fn(),
    leadClosed: vi.fn(),
    debateRunning: () => false,
    replacement: {
      isWorking: () => !areGone,
      isClear: () => areGone,
      clear: async () => areGone,
      carryBudget: async (from, to) => {
        carried.push([from, to])
      }
    }
  }
  const create = vi.fn(async (_input: { sessionId: string; messageId: string }) => undefined)
  const preview = await host.freshStarts.preview(SESSION, { person: true })
  if (!preview.ok) {
    throw new Error(preview.reason)
  }
  expect(preview.isWorking).toBe(true)
  const fields = { previewId: preview.previewId }
  const start = () =>
    host.freshStarts.start(
      { envelope: envelope('agentSession.freshStart', fields), ...fields },
      { person: true },
      { newSessionId: () => 'next', create }
    )

  expect(await start()).toEqual({ ok: false, reason: 'agent-running' })
  expect(create).not.toHaveBeenCalled()

  areGone = true
  expect(await start()).toMatchObject({ ok: true, sessionId: 'next' })
  expect(create).toHaveBeenCalledTimes(1)
  const { sessionId, messageId } = create.mock.calls[0]?.[0] ?? {}
  expect(carried).toEqual([[SESSION, { sessionId, messageId }]])
})

it('says that what the agent left running in the background is stopped too', async () => {
  expect(await host.freshStarts.preview(SESSION, { person: true })).toMatchObject({
    isWorking: false
  })
  children = [childRecord({ id: 'left-running', kind: 'unknown' })]
  expect(await host.freshStarts.preview(SESSION, { person: true })).toMatchObject({
    isWorking: true
  })
})

it('goes on once the agent of a host that ended is proven gone', async () => {
  const { root, store: ended } = hostTestState()
  await ended.renewLeases([])
  const relaunched = `${root}-relaunched`
  onTestFinished(() => rm(relaunched, { recursive: true, force: true }))
  await cp(root, relaunched, { recursive: true, filter: (path) => !path.includes('.lock') })
  const store = await openTestAgentSessionRecordStore(relaunched)
  const next = new StructuredAgentSessionHost({
    agents: claudeAndCodexDeclared(),
    logger: { warn: () => undefined, error: () => undefined },
    store,
    adapter: { ...adapter(), contextStanding: () => ({ state: 'on' }) },
    journalDatabase: openTestJournalHostDatabase(relaunched),
    claimKeyId: 'key-1',
    mintSpawnToken: () => 'spawn-next',
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    resolveWorkspacePath: host.deps.resolveWorkspacePath,
    now: () => NOW
  })
  replaceHostTestState({ store, host: next })
  const preview = await next.freshStarts.preview(SESSION, { person: true })
  if (!preview.ok) {
    throw new Error(preview.reason)
  }
  const fields = { previewId: preview.previewId }

  expect(store.getRecord(SESSION)?.lease.unreconciled).toBe(true)
  expect(
    await next.freshStarts.start(
      { envelope: envelope('agentSession.freshStart', fields), ...fields },
      { person: true },
      { newSessionId: () => 'next', create: async () => undefined }
    )
  ).toMatchObject({ ok: true, sessionId: 'next' })
})
