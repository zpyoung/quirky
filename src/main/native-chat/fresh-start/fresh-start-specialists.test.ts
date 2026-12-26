// What a fresh start does with the agents that work for the chat it replaces, on the real host. Only
// they and the runtime that makes the new chat are doubles.

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import type { AgentChildWorkView } from '../../../shared/agent-status-child-work-view'
import type { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import { HOST_TEST_SESSION as SESSION } from '../agent-session-wire/structured-agent-session-host-test-data'
import {
  attachParams,
  CALLER,
  envelope,
  hostTestState,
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
