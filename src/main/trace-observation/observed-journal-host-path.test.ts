// The installed host callback, exercised through a real structured host (FAB-84/FAB-87):
// stand-in provider frames land in the chat's real journal, commits fan out through the host's
// delivery, and Observe collects them only once a grant exists. No real chat or session.

import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity
} from '../../shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import type { AgentSessionRecordStore } from '../runtime/agent-session-record-store'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session-record-store-test-harness'
import { openTestJournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database-test-support'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { NO_STRUCTURED_AGENTS } from '../native-chat/agent-session-wire/structured-agent-session-adapter-router-test-support'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId,
  resetHostTestOperationIds
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import { codexProviderHandle } from '../../shared/agent-session-provider-handle-encoding'
import { observedJournalTraces, type ObservedJournal } from './observed-journal-traces'
import { TraceObservationService } from './trace-observation-service'

const CALLER = { callerKey: 'client-1' }
const PROJECT = 'project:alpha'

let root: string
let store: AgentSessionRecordStore
let host: StructuredAgentSessionHost
let acquire: Mock<StructuredAgentSessionAdapter['acquire']>
let dispatch: Mock<StructuredAgentSessionAdapter['dispatch']>
let service: TraceObservationService
let observer: ReturnType<typeof observedJournalTraces>
let hostNow: number
let generation = 0
let observerCalls = 0

async function send(text: string): Promise<string> {
  const body = hostTestMessage(text)
  const params = {
    envelope: {
      sessionId: SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: store.getRecord(SESSION)?.lease.runtimeFence ?? 0,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.send',
        sessionId: SESSION,
        fields: { body }
      })
    },
    body
  }
  const sent = await host.send(CALLER, params)
  expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true })
  return params.envelope.clientOperationId
}

const dispatchWaiters: (() => void)[] = []

/** Resolves when the adapter.dispatch mock is next called: registered before the send. */
function nextDispatch(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  dispatchWaiters.push(resolve)
  return promise
}

function providerSink() {
  const events = acquire.mock.calls.at(-1)?.[0].events
  if (!events) {
    throw new Error('no acquired provider sink')
  }
  return events
}

const quirky = (clientMessageId: string): AgentJournalItemIdentity => ({
  provider: 'quirky',
  clientMessageId
})

/** One ordinary turn as provider frames: turn open, a completed command, turn settled. The
 *  prompt row is the host send's own, already in the journal before these frames. */
async function driveTurn(turnId: string): Promise<void> {
  const sink = providerSink()
  const turnItemId = agentJournalItemKey(quirky(`lifecycle-${turnId}`))
  const turnScope = { kind: 'turn' as const, turnItemId }
  const turn = (body: Extract<AgentJournalItemBody, { kind: 'turn' }>) =>
    sink.appendItem(quirky(`lifecycle-${turnId}`), body, { turnScope: AGENT_JOURNAL_THREAD_SCOPE })
  turn({ kind: 'turn', turnId, state: 'running', startedAt: hostNow })
  const call = quirky(`call-${turnId}`)
  const running: Extract<AgentJournalItemBody, { kind: 'tool-call' }> = {
    kind: 'tool-call',
    callId: `call-${turnId}`,
    name: 'shell',
    input: { command: 'pnpm test', cwd: '/work/alpha' },
    state: 'running'
  }
  sink.appendItem(call, running, { turnScope })
  sink.appendItem(
    call,
    {
      ...running,
      state: 'completed',
      exitCode: 0,
      durationMs: 1250,
      output: { head: 'ok', byteLength: 2, digest: '0'.repeat(64), truncated: false }
    },
    { turnScope }
  )
  turn({ kind: 'turn', turnId, state: 'completed', outcome: 'success', startedAt: hostNow })
  sink.publish()
  await host.flushStreamedEvents(SESSION)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-observed-host-path-'))
  resetHostTestOperationIds()
  generation = 0
  observerCalls = 0
  dispatchWaiters.length = 0
  hostNow = HOST_TEST_NOW
  acquire = vi.fn(async ({ fence, spawnToken }) => ({
    process: { hostId: 'local', pid: 4242, processStartTimeMs: 1_700_000_000_000, spawnToken },
    link: {
      linkId: `link-${fence}`,
      handle: codexProviderHandle(THREAD),
      origin: generation === 0 ? ('created' as const) : ('resumed' as const),
      mintedAtFence: fence,
      observedAt: HOST_TEST_NOW
    },
    acquisitionGeneration: `generation-${++generation}`
  }))
  dispatch = vi.fn(async () => {
    dispatchWaiters.shift()?.()
    return { state: 'admitted' as const }
  })
  store = await openTestAgentSessionRecordStore(root)
  service = new TraceObservationService({
    directory: join(root, 'observe'),
    hostId: async () => 'host-raw-id',
    consentHost: async () => 'host-raw-id',
    catalog: async () => ({
      projects: [{ id: 'alpha', displayName: 'Alpha', sourceRepoIds: ['repo-1'] }],
      folders: [],
      worktrees: [
        { id: 'workspace-1', repoId: 'repo-1', projectId: null, branch: 'refs/heads/main' }
      ]
    })
    // No injected clock: the host opens journals without one, so rows stamp real time and
    // Observe must share that clock or its opened-at gate rejects granted rows as stale.
  })
  await service.start()
  observer = observedJournalTraces({
    service: () => service,
    record: (sessionId) => store.getRecord(sessionId) ?? null
  })
  host = new StructuredAgentSessionHost({
    agents: NO_STRUCTURED_AGENTS,
    logger: createStructuredAgentSessionLogger(),
    store,
    adapter: {
      open: async () => ({ reportedOptions: { model: '' } }),
      acquire,
      releaseAcquisition: vi.fn(async () => true),
      closeSession: vi.fn(async () => true),
      dispatch,
      cancelTurn: vi.fn(async () => ({ cancelled: true })),
      answerPrompt: vi.fn(async () => undefined),
      setOption: vi.fn(async () => undefined)
    },
    journalDatabase: openTestJournalHostDatabase(root),
    journalTraceObserver: Object.assign(
      (sessionId: string, journal: ObservedJournal) => {
        observerCalls += 1
        observer(sessionId, journal)
      },
      { settled: observer.settled }
    ),
    claimKeyId: 'key-1',
    mintSpawnToken: () => `spawn-${generation + 1}`,
    now: () => hostNow
  })
  await expect(host.attach(CALLER, hostTestAttachParams(null))).resolves.toMatchObject({
    ok: true
  })
})

afterEach(async () => {
  await host.flushAllStreamedEvents()
  service.stop()
  await rm(root, { recursive: true, force: true })
})

describe('an ordinary chat under the installed Observe callback', () => {
  it('collects nothing before consent, then only the granted turn, with prompts unchanged', async () => {
    const offDispatch = nextDispatch()
    const offId = await send('off prompt')
    await offDispatch
    await driveTurn('turn-1')
    await observer.settled(SESSION)

    // No grant: Observe storage was never created, let alone read into.
    expect(existsSync(join(root, 'observe', 'control.sqlite'))).toBe(false)
    expect(existsSync(join(root, 'observe', 'events.sqlite'))).toBe(false)
    const journal = host['sessions'].get(SESSION)?.journal
    if (!journal) {
      throw new Error('the attached chat has no journal')
    }
    const userPrompts = () =>
      journal
        .snapshot()
        .items.filter((item) => item.body.kind === 'message' && item.body.role === 'user')
        .map((item) =>
          item.body.kind === 'message'
            ? item.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
            : ''
        )
    expect(userPrompts()).toEqual(['off prompt'])

    hostNow = HOST_TEST_NOW + 1000
    await service.enable({
      project: PROJECT,
      agent: 'codex',
      workspaces: null,
      branches: null,
      holdouts: [],
      exportTo: [],
      limits: { maxAgeDays: 14, maxBytes: 1024 * 1024 }
    })
    hostNow = HOST_TEST_NOW + 2000
    const onDispatch = nextDispatch()
    const onId = await send('on prompt')
    await onDispatch
    await driveTurn('turn-2')
    await observer.settled(SESSION)

    // The producer only reads: exactly the two sends exist as prompt rows, one per send.
    expect(userPrompts()).toEqual(['off prompt', 'on prompt'])
    const settledItems = journal.snapshot().items.length
    await observer.settled(SESSION)
    expect(journal.snapshot().items.length).toBe(settledItems)

    const page = await service.readAsPerson(PROJECT, 'codex', { limit: 512 })
    expect(page.status).toBe('page')
    const events = page.status === 'page' ? page.events : []
    const settlements = events.filter(
      (event): event is Extract<(typeof events)[number], { type: 'settlement' }> =>
        event.type === 'settlement' && event.target === 'turn'
    )
    // The pre-consent turn is absent; the granted turn settled exactly once. Diagnostics
    // distinguish admission/storage (observer calls, grant state, stored count) from
    // adapter placement (journal kinds present but no settlement events).
    const items = journal.snapshot().items
    const diag = {
      observerCalls,
      journalAgent: journal.agent,
      journalKinds: [...new Set(items.map((item) => item.body.kind))].slice(0, 24),
      observedAtMin: Math.min(...items.map((item) => item.observedAt)),
      observedAtMax: Math.max(...items.map((item) => item.observedAt)),
      eventsStored: events.length,
      scopes: (await service.status()).scopes.map((scope) => ({
        agent: scope.agent,
        observing: scope.state === 'observing'
      }))
    }
    expect(
      settlements.map((event) => event.outcome),
      JSON.stringify(diag)
    ).toEqual(['success'])
    expect(JSON.stringify(events)).not.toContain('off prompt')
    expect(JSON.stringify(events)).not.toContain('on prompt')

    // No extra request was caused by observing: one dispatch per send, in order, with the
    // exact payloads, and none further through settle (asserted here, after it).
    const inputs = dispatch.mock.calls.map(([input]) => input)
    expect(inputs.map((input) => input.clientMessageId)).toEqual([offId, onId])
    expect(
      inputs.map((input) =>
        input.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
      )
    ).toEqual(['off prompt', 'on prompt'])
  })
})
