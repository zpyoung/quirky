// What a chat that owes a fresh start sends, through the real host, store, journal and files. Only
// the agent is a double.

import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it, vi, type Mock } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import { openTestAgentSessionRecordStore } from '../../runtime/agent-session-record-store-test-harness'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session-record'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import type { StructuredAgentSessionAdapter } from '../agent-session-wire/structured-agent-session-adapter'
import { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestOperationId,
  hostTestMessage
} from '../agent-session-wire/structured-agent-session-host-test-data'
import {
  attachParams,
  CALLER,
  envelope,
  hostTestState,
  replaceHostTestState
} from '../agent-session-wire/structured-agent-session-host-test-harness'
import { ALL_SPENT } from '../check-plan/check-plan-records'
import { filesNamedIn } from './approved-files'
import { FreshStartRecords } from './fresh-start-records'

const REQUEST = 'Fix the timeout in `src/retry.ts` as @docs/plan.md says.'

let host: StructuredAgentSessionHost
let dispatch: Mock<StructuredAgentSessionAdapter['dispatch']>
let acquire: Mock<StructuredAgentSessionAdapter['acquire']>
let workspace: string
let plan: string
let code: string
let records: FreshStartRecords
let openerId: string
let rootDir: string
let location: AgentSessionExecutionLocation

beforeEach(async () => {
  const state = hostTestState()
  ;({ host, dispatch, acquire } = state)
  rootDir = state.root
  openerId = hostTestOperationId()
  workspace = join(state.root, 'workspace')
  plan = join(workspace, 'docs/plan.md')
  code = join(workspace, 'src/retry.ts')
  await mkdir(join(workspace, 'docs'), { recursive: true })
  await mkdir(join(workspace, 'src'))
  await writeFile(plan, 'Retry twice.\n')
  await writeFile(code, 'retry\n')
  host.deps.resolveWorkspacePath = async () => workspace
  records = new FreshStartRecords(() => openTestJournalHostDatabase(state.root))
  location = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'folder-1',
    workspaceKind: 'folder'
  }
  expect(await host.attach(CALLER, attachParams({ location }))).toMatchObject({ ok: true })
  records.begin({
    parentId: 'parent',
    requestId: 'request',
    operationId: 'press',
    successorId: SESSION,
    messageId: openerId,
    approval: {
      words: [{ id: 'request', kind: 'request', text: REQUEST }],
      olderMessages: 0,
      ...(await filesNamedIn([REQUEST], [], workspace)),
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
  records.markStarted(SESSION)
})

/** Sends as a client does, and gives what became of it and what the agent was given. */
async function sendAs(target: StructuredAgentSessionHost, text: string, operationId?: string) {
  const body = hostTestMessage(text)
  const params = {
    envelope: envelope(
      'agentSession.send',
      { body },
      operationId ? { clientOperationId: operationId } : {}
    ),
    body
  }
  const before = dispatch.mock.calls.length
  expect(await target.send(CALLER, params)).toMatchObject({ ok: true })
  const state = await vi.waitFor(async () => {
    const { submissions } = await target.journalSnapshot(SESSION)
    const sent = submissions.find(
      ({ clientMessageId }) => clientMessageId === params.envelope.clientOperationId
    )
    expect(sent?.dispatchState).toMatch(/accepted|rejected/)
    return sent?.dispatchState
  })
  return {
    state,
    given: dispatch.mock.calls
      .slice(before)
      .map(([input]) =>
        input.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
      )
  }
}

const restartedHost = async () => {
  const held = host.deps.store.getRecord(SESSION)?.lease.runtimeFence ?? 0
  const store = await openTestAgentSessionRecordStore(rootDir)
  const restarted = new StructuredAgentSessionHost({
    ...host.deps,
    store,
    journalDatabase: openTestJournalHostDatabase(rootDir),
    mintSpawnToken: () => 'spawn-b',
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  replaceHostTestState({ store, host: restarted })
  const refused = await restarted.attach(CALLER, hostTestAttachParams(held, { location }))
  if (refused.ok) {
    throw new Error('a fence from the previous host generation was accepted')
  }
  expect(refused.refusal.code).toBe('agent_session_checkpoint_stale')
  const current = refused.refusal.currentFence ?? 0
  expect(current).toBeGreaterThan(held)
  expect(await restarted.attach(CALLER, hostTestAttachParams(current, { location }))).toMatchObject(
    {
      ok: true
    }
  )
  return restarted
}

const send = (text: string) => sendAs(host, text)

const whyHeld = async (): Promise<string[]> =>
  (await host.journalSnapshot(SESSION)).items.flatMap(({ body }) =>
    body.kind === 'status' && body.text?.startsWith('Quirky didn’t send') ? [body.text] : []
  )

it('gives the agent the handoff with the first message, and with no later one', async () => {
  const first = await send('Look at the timer first.')
  expect(first.state).toBe('accepted')
  expect(first.given).toHaveLength(1)
  expect(first.given[0]).toContain(REQUEST)
  expect(first.given[0]).toMatch(/Look at the timer first\.$/)
  await vi.waitFor(() => expect(records.ofSuccessor(SESSION)?.state).toBe('sent'))

  expect((await send('Anything else?')).given).toEqual(['Anything else?'])
})

it('never re-arms on ordinary sends after a restart without explicit reauthorization', async () => {
  // Same kill window, but no explicit fresh-start action on the restarted host:
  // ordinary sends must never duplicate, whatever the opener submission says.
  const opener = await sendAs(host, 'Start fresh on this request.', openerId)
  expect(opener.given[0]).toContain(REQUEST)
  await vi.waitFor(() => expect(records.ofSuccessor(SESSION)?.state).toBe('sent'))
  const restarted = await restartedHost()
  const first = await sendAs(restarted, 'Go on.')
  expect(first.state).toBe('accepted')
  expect(first.given).toEqual(['Go on.'])
})

it('leaves the handoff spent after a restart when the provider turn did land', async () => {
  await sendAs(host, 'Start fresh on this request.', openerId)
  await vi.waitFor(() => expect(records.ofSuccessor(SESSION)?.state).toBe('sent'))
  expect(
    (await host.journalSnapshot(SESSION)).submissions.some(
      (s) => s.clientMessageId === openerId && s.dispatchState === 'accepted'
    )
  ).toBe(true)
  const events = acquire.mock.calls.at(-1)?.[0].events
  expect(events).toBeDefined()
  events?.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'turn-1', ordinal: 99 },
    { kind: 'turn', turnId: 'turn-1', state: 'completed' },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await host.flushStreamedEvents(SESSION)
  const restarted = await restartedHost()
  const first = await sendAs(restarted, 'Go on.')
  expect(first.state).toBe('accepted')
  expect(first.given).toEqual(['Go on.'])
})

it('goes ahead of words that open with a path, and lets a command run alone', async () => {
  host.deps.adapter.readCommands = () => [{ name: 'review', kind: 'command' }]
  expect((await send('/review the diff')).given).toEqual(['/review the diff'])

  const { given } = await send('/tmp/retry.log shows it.')
  expect(given[0]).toContain(REQUEST)
  expect(given[0]).toMatch(/\/tmp\/retry\.log shows it\.$/)
})

it('gives the request again to the agent that takes over after a rewind', async () => {
  vi.spyOn(host.deps.agents, 'supportsPortableRewind').mockReturnValue(true)
  const journal = await host.conversationJournal(SESSION)
  await journal.appendItem(
    { provider: 'quirky', clientMessageId: 'fork' },
    { kind: 'fork', fromSessionId: 'parent', freshStart: true, asked: [REQUEST] },
    {
      fence: host.deps.store.getRecord(SESSION)!.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
  await send('Look at the timer first.')
  const { items, cursor } = await host.journalSnapshot(SESSION)
  const fields = {
    itemId: items.find(({ body }) => body.kind === 'message')!.itemId,
    expectedEpoch: cursor.epoch
  }
  const rewound = await host.rewind(CALLER, {
    ...fields,
    envelope: envelope('agentSession.rewind', fields)
  })
  expect(rewound).toMatchObject({ ok: true })

  const { given } = await send('Start over.')

  expect(given[0]).toContain(REQUEST)
  expect(given[0]).not.toContain('Look at the timer first.')
})

it('sends nothing while a named file isn’t what the person approved, and says why', async () => {
  await writeFile(plan, 'Retry forever.\n')
  expect(await send('Go on.')).toEqual({ state: 'rejected', given: [] })
  expect((await whyHeld()).join('\n')).toContain('Changed: "docs/plan.md".')

  const again = await send('Go on with it as it is.')
  expect(again.state).toBe('accepted')
  expect(again.given[0]).toContain(REQUEST)
})

it('looks for a missing file again, and holds for a change to it once it is back', async () => {
  await rm(plan)
  expect(await send('Go on.')).toEqual({ state: 'rejected', given: [] })
  expect((await whyHeld()).join('\n')).toContain('Missing or unreadable: "docs/plan.md".')

  await writeFile(plan, 'Retry twice.\n')
  await writeFile(code, 'edited\n')
  expect(await send('It is back.')).toEqual({ state: 'rejected', given: [] })
  await writeFile(plan, 'Retry forever.\n')
  expect(await send('Go on now.')).toEqual({ state: 'rejected', given: [] })
  expect((await whyHeld()).slice(1)).toEqual([
    expect.stringContaining('Changed: "src/retry.ts". Send'),
    expect.stringContaining('Changed: "docs/plan.md". Send')
  ])

  const { given } = await send('Go on with them as they are.')
  expect(given[0]).toContain('Named by the user: open docs/plan.md')
  expect(given[0]).not.toContain('can’t find or read')
})
