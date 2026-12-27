// Ordinary Codex and Claude chats under Observe consent (FAB-84/FAB-87): the journal adapter
// reaches the one Observe ingest, and only there. Fixtures are synthetic journals; the service
// and its storage are real, in a disposable directory.

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host'
import type { AgentJournalRenderItem } from '../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import {
  FIXTURE_PRIVATE_TEXT,
  journalConformanceReads
} from '../../shared/agent-trajectory/journal-conformance-fixtures'
import { readJournalTrajectory } from '../../shared/agent-trajectory/journal-trajectory'
import { scopedAttemptSummaries } from '../../shared/trajectory-history'
import { chatTurnTraces } from './chat-turn-trace'
import { observedJournalTraces, type ObservedJournal } from './observed-journal-traces'
import { TraceObservationService, type TraceEnableRequest } from './trace-observation-service'
import { ALPHA_WORKSPACE, TRACE_CATALOG } from './trace-observation-test-fixture'

const BASE = Date.UTC(2026, 11, 24, 10)
const SESSION = 'session-raw-id'
const FOLDER_PROJECT = 'folder:notes'

type ChatRecord = {
  sessionId: string
  provider: string
  location: {
    executionHostId: ExecutionHostId
    wslDistro: string | null
    workspaceId: string
    workspaceKind: 'folder' | 'git-worktree'
  }
}

const folderRecord = (provider: string): ChatRecord => ({
  sessionId: SESSION,
  provider,
  location: {
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    wslDistro: null,
    workspaceId: 'folder:notes',
    workspaceKind: 'folder'
  }
})

let root: string
let service: TraceObservationService
let now: number
let record: ChatRecord
let observe: ReturnType<typeof observedJournalTraces>
let snapshots: number

const journalAt = (items: readonly AgentJournalRenderItem[]): ObservedJournal => ({
  snapshot: () => {
    snapshots += 1
    return {
      sessionId: SESSION,
      cursor: { epoch: 'epoch-1', sequence: items.length },
      items: [...items],
      submissions: []
    }
  }
})

const offer = async (reads: readonly (readonly AgentJournalRenderItem[])[]): Promise<void> => {
  for (const items of reads) {
    observe(SESSION, journalAt(items))
    await observe.settled(SESSION)
  }
}

const enable = (project: string, request: Partial<TraceEnableRequest> = {}) =>
  service.enable({
    project,
    agent: 'codex',
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo: [],
    limits: { maxAgeDays: 14, maxBytes: 1024 * 1024 },
    ...request
  })

const stored = async (project: string, agent: string): Promise<TrajectoryEvent[]> => {
  const page = await service.readAsPerson(project, agent, { limit: 512 })
  return page.status === 'page' ? page.events : []
}

const observedMs = (event: TrajectoryEvent): number =>
  typeof event.observedAt === 'string' ? Date.parse(event.observedAt) : Number.NaN

const turnSettlements = (events: readonly TrajectoryEvent[]) =>
  events.filter(
    (event): event is Extract<TrajectoryEvent, { type: 'settlement' }> =>
      event.type === 'settlement' && event.target === 'turn'
  )

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-observed-journal-'))
  now = BASE - 1000
  service = new TraceObservationService({
    directory: join(root, 'observe'),
    hostId: async () => 'host-raw-id',
    consentHost: async () => 'host-raw-id',
    catalog: async () => TRACE_CATALOG,
    now: () => now
  })
  await service.start()
  record = folderRecord('codex')
  snapshots = 0
  observe = observedJournalTraces({
    service: () => service,
    record: () => record
  })
})

afterEach(() => {
  service.stop()
  rmSync(root, { recursive: true, force: true })
})

describe('ordinary chats producing Observe traces', () => {
  it('collects a Codex chat only under its grant, with no private text or duplicate spans', async () => {
    await enable(FOLDER_PROJECT)
    const reads = journalConformanceReads('codex', 'success')
    const itemsBefore = JSON.stringify(reads.at(-1))
    await offer(reads)

    // The journal itself is only read: offering it changes no row.
    expect(JSON.stringify(reads.at(-1))).toBe(itemsBefore)

    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(events.length).toBeGreaterThan(0)
    expect(turnSettlements(events).map((event) => event.outcome)).toContain('success')

    const ids = events.map((event) => event.id)
    expect(new Set(ids).size).toBe(ids.length)

    const held = JSON.stringify(events)
    for (const marker of FIXTURE_PRIVATE_TEXT) {
      expect(held).not.toContain(marker)
    }

    // Every direct-adapter tool ending is present; incremental offers may also keep the starts.
    const direct = readJournalTrajectory({
      scope: { project: 'p', host: 'h', session: SESSION, run: 'r' },
      epoch: 'epoch-1',
      items: reads.at(-1) ?? [],
      history: { from: 'start', agent: 'codex' }
    }).events
    const ended = (list: readonly TrajectoryEvent[]) =>
      list.filter(
        (event) => event.type === 'tool' && event.phase === 'ended' && event.outcome === 'success'
      ).length
    expect(ended(events)).toBeGreaterThanOrEqual(ended(direct))
  })

  it('reads no journal and creates no storage while collection is off', async () => {
    const reads = journalConformanceReads('codex', 'success')
    const itemsBefore = JSON.stringify(reads.at(-1))
    await offer(reads)

    expect(snapshots).toBe(0)
    expect(JSON.stringify(reads.at(-1))).toBe(itemsBefore)
    expect(existsSync(join(root, 'observe', 'control.sqlite'))).toBe(false)
    expect(existsSync(join(root, 'observe', 'events.sqlite'))).toBe(false)
  })

  it('does not collect rows from before consent when the grant starts mid-chat', async () => {
    const reads = journalConformanceReads('codex', 'success')
    await offer(reads.slice(0, 1))
    now = BASE + 4500
    await enable(FOLDER_PROJECT)
    await offer([reads.at(-1) ?? []])

    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(events.length).toBeGreaterThan(0)
    for (const event of events) {
      expect(observedMs(event)).toBeGreaterThanOrEqual(BASE + 4500)
    }
  })

  it('keeps provider collections apart when the chat switches agent', async () => {
    await enable(FOLDER_PROJECT)
    const reads = journalConformanceReads('codex', 'success')
    await offer(reads.slice(0, 1))
    const codexBefore = await stored(FOLDER_PROJECT, 'codex')
    expect(codexBefore.length).toBeGreaterThan(0)

    record = folderRecord('claude')
    await offer(reads.slice(0, 1))
    await expect(service.readAsPerson(FOLDER_PROJECT, 'claude', { limit: 16 })).rejects.toThrow()

    await enable(FOLDER_PROJECT, { agent: 'claude' })
    await offer([reads.at(-1) ?? []])
    const claude = await stored(FOLDER_PROJECT, 'claude')
    expect(claude.length).toBeGreaterThan(0)
    expect(await stored(FOLDER_PROJECT, 'codex')).toHaveLength(codexBefore.length)

    const codexIds = new Set(codexBefore.map((event) => event.id))
    expect(claude.every((event) => !codexIds.has(event.id))).toBe(true)
  })

  it('collects a git-worktree chat under its project grant', async () => {
    record = {
      sessionId: SESSION,
      provider: 'claude',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: ALPHA_WORKSPACE,
        workspaceKind: 'git-worktree'
      }
    }
    await enable('project:alpha', { agent: 'claude' })
    await offer(journalConformanceReads('claude', 'success'))
    expect((await stored('project:alpha', 'claude')).length).toBeGreaterThan(0)
  })

  it('survives a skipped update and repeated snapshots without duplicating spans', async () => {
    await enable(FOLDER_PROJECT)
    const reads = journalConformanceReads('codex', 'success')
    await offer([reads[0] ?? [], reads.at(-1) ?? [], reads.at(-1) ?? []])

    const events = await stored(FOLDER_PROJECT, 'codex')
    const ids = events.map((event) => event.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(turnSettlements(events).map((event) => event.outcome)).toContain('success')
  })

  it('records a delayed child under its parent attempt', async () => {
    await enable(FOLDER_PROJECT)
    const reads = journalConformanceReads('codex', 'success')
    await offer(reads)

    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(events.some((event) => event.type === 'child')).toBe(true)
    const first = events[0]
    expect(first).toBeDefined()
    if (!first) {
      return
    }
    const { summaries } = scopedAttemptSummaries(events, {
      project: first.scope.project,
      host: first.scope.host
    })
    expect(
      summaries.some((summary) => !('unknown' in summary.origin) && 'parent' in summary.origin)
    ).toBe(true)
  })

  it('stops on revoke, erases history, and does not resurrect it on the next offer', async () => {
    await enable(FOLDER_PROJECT)
    const reads = journalConformanceReads('codex', 'success')
    await offer(reads)
    const beforeIds = new Set((await stored(FOLDER_PROJECT, 'codex')).map((event) => event.id))
    expect(beforeIds.size).toBeGreaterThan(0)

    await service.stopCollecting(FOLDER_PROJECT, 'codex')
    await offer([reads.at(-1) ?? []])
    expect((await stored(FOLDER_PROJECT, 'codex')).map((event) => event.id)).toEqual([...beforeIds])

    now = BASE + 4500
    await service.erase(FOLDER_PROJECT, 'codex')
    expect(await stored(FOLDER_PROJECT, 'codex')).toEqual([])

    await enable(FOLDER_PROJECT)
    await offer([reads.at(-1) ?? []])
    const after = await stored(FOLDER_PROJECT, 'codex')
    expect(after.length).toBeGreaterThan(0)
    for (const event of after) {
      expect(observedMs(event)).toBeGreaterThan(BASE + 4500)
      expect(beforeIds.has(event.id)).toBe(false)
    }
  })

  it('refuses a held-out workspace and a remote session, leaving the chat untouched', async () => {
    await enable(FOLDER_PROJECT, { holdouts: ['notes'] })
    const reads = journalConformanceReads('codex', 'success')
    const itemsBefore = JSON.stringify(reads.at(-1))
    await offer(reads)
    expect(await stored(FOLDER_PROJECT, 'codex')).toEqual([])
    expect(JSON.stringify(reads.at(-1))).toBe(itemsBefore)

    record = {
      ...folderRecord('codex'),
      location: {
        ...folderRecord('codex').location,
        executionHostId: toSshExecutionHostId('remote')
      }
    }
    await offer(reads)
    expect(await stored(FOLDER_PROJECT, 'codex')).toEqual([])
  })

  it('shows the finished turn as recorded through the existing chat-turn trace surface', async () => {
    await enable(FOLDER_PROJECT)
    now = BASE + 60_000
    const reads = journalConformanceReads('codex', 'success')
    await offer(reads)

    const items = reads.at(-1) ?? []
    const turnItem = items.find((item) => readAgentJournalTurn(item.body) !== null)
    const lifecycle = turnItem ? readAgentJournalTurn(turnItem.body) : null
    expect(turnItem).toBeDefined()
    expect(lifecycle).not.toBeNull()

    const trace = await chatTurnTraces({ service: () => service, record: () => record })(SESSION, {
      turnId: lifecycle?.turnId ?? '',
      journalItemId: turnItem?.itemId ?? '',
      since: BASE
    })
    expect(trace.state).toBe('recorded')
    expect(trace.evidence.length).toBeGreaterThan(0)
    expect(trace.evidence.length).toBeLessThanOrEqual(5)
  })

  it('never infers a successful attempt from an interrupted turn', async () => {
    await enable(FOLDER_PROJECT, { agent: 'claude' })
    record = folderRecord('claude')
    await offer(journalConformanceReads('claude', 'interruption'))

    const events = await stored(FOLDER_PROJECT, 'claude')
    expect(events.length).toBeGreaterThan(0)
    for (const settlement of turnSettlements(events)) {
      expect(settlement.outcome).not.toBe('success')
    }
    const first = events[0]
    if (!first) {
      return
    }
    const { summaries } = scopedAttemptSummaries(events, {
      project: first.scope.project,
      host: first.scope.host
    })
    for (const summary of summaries) {
      expect(summary.outcome).not.toBe('success')
    }
  })

  it('leaves the chat untouched when Observe cannot open a collection', async () => {
    const logged: string[] = []
    const broken = observedJournalTraces({
      service: () =>
        ({
          openCollection: async () => {
            throw new Error('storage exploded')
          }
        }) as unknown as TraceObservationService,
      record: () => record,
      log: (message) => logged.push(message)
    })
    const reads = journalConformanceReads('codex', 'success')
    const itemsBefore = JSON.stringify(reads.at(-1))
    broken(SESSION, journalAt(reads.at(-1) ?? []))
    await broken.settled(SESSION)
    expect(logged).toHaveLength(1)
    expect(snapshots).toBe(0)
    expect(JSON.stringify(reads.at(-1))).toBe(itemsBefore)
  })
})

describe('provider parity from stored ordinary chats', () => {
  it('matches the turn outcome the shared summarizer reads from each provider', async () => {
    for (const agent of ['codex', 'claude'] as const) {
      record = folderRecord(agent)
      await enable(FOLDER_PROJECT, { agent })
      await offer(journalConformanceReads(agent, 'success'))
      const events = await stored(FOLDER_PROJECT, agent)
      const outcomes = turnSettlements(events).map((event) => event.outcome)
      expect(outcomes).toContain('success')
      expect(outcomes.every((outcome) => outcome === 'success')).toBe(true)
      expect(events.some((event) => event.type === 'child')).toBe(true)
    }
  })
})
