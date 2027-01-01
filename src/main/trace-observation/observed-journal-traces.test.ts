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
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session-journal-types'
import type { JournalReadSince } from '../native-chat/agent-session-journal/journal-store-contracts'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import {
  FIXTURE_PRIVATE_TEXT,
  FixtureJournal,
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

/** A journal stand-in with row-level appends: setItems synthesizes one tail row per changed item. */
class FakeJournal implements ObservedJournal {
  items: AgentJournalRenderItem[] = []
  epoch = 'epoch-1'
  agent = 'codex'
  private readonly created: Record<string, number> = {}
  private rowSeq = 0
  private readonly rows: { seq: number; itemId: string }[] = []
  private readonly seen = new Map<string, number>()

  setItems(items: readonly AgentJournalRenderItem[]): void {
    this.items = [...items]
    for (const item of items) {
      if (this.created[item.itemId] === undefined) {
        this.created[item.itemId] = ++this.rowSeq
        this.seen.set(item.itemId, item.revision)
        this.rows.push({ seq: this.rowSeq, itemId: item.itemId })
      } else if (this.seen.get(item.itemId) !== item.revision) {
        this.seen.set(item.itemId, item.revision)
        this.rows.push({ seq: ++this.rowSeq, itemId: item.itemId })
      }
    }
  }

  private placed(item: AgentJournalRenderItem): AgentJournalRenderItem {
    return { ...item, sequence: this.created[item.itemId] ?? item.sequence }
  }

  cursor(): { epoch: string; sequence: number } {
    return { epoch: this.epoch, sequence: this.rowSeq }
  }

  snapshot(): AgentJournalSnapshot {
    snapshots += 1
    return {
      sessionId: SESSION,
      cursor: this.cursor(),
      items: this.items.map((item) => this.placed(item)),
      submissions: []
    }
  }

  readSince(cursor: { epoch: string; sequence: number }): JournalReadSince {
    if (cursor.epoch !== this.epoch) {
      return { ok: false, reset: 'epoch_changed' }
    }
    if (cursor.sequence > this.rowSeq) {
      return { ok: false, reset: 'cursor_ahead' }
    }
    return {
      ok: true,
      rows: this.rows
        .filter((row) => row.seq > cursor.sequence)
        .map((row) => ({ kind: 'item', itemId: row.itemId }) as never),
      cursor: this.cursor()
    }
  }

  item(itemId: string): AgentJournalRenderItem | null {
    const found = this.items.find((item) => item.itemId === itemId)
    return found ? this.placed(found) : null
  }
}

let journal: FakeJournal

const journalAt = (items: readonly AgentJournalRenderItem[]): ObservedJournal => {
  journal.setItems(items)
  return journal
}

const offer = async (reads: readonly (readonly AgentJournalRenderItem[])[]): Promise<void> => {
  // Establish the collection boundary before any rows exist, when granted.
  observe(SESSION, journal)
  await observe.settled(SESSION)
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
  journal = new FakeJournal()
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
    // The pre-consent turn itself never settles here: it was created before the boundary.
    expect(turnSettlements(events)).toEqual([])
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
    // The same Codex rows under a Claude record collect nothing: provenance, not the
    // current provider, decides which stretch a row belongs to.
    expect(claude).toEqual([])
    expect(await stored(FOLDER_PROJECT, 'codex')).toHaveLength(codexBefore.length)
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
    journal.agent = 'claude'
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

    now = BASE - 500
    await service.erase(FOLDER_PROJECT, 'codex')
    // The erased collection is closed to person reads until a fresh grant opens a new one.
    await expect(service.readAsPerson(FOLDER_PROJECT, 'codex', { limit: 16 })).rejects.toThrow(
      'collection_closed'
    )

    await enable(FOLDER_PROJECT)
    // Re-offering the erased journal resurrects nothing: its rows were created at or
    // before the new collection boundary, whatever their timestamps say.
    await offer([reads.at(-1) ?? []])
    expect(await stored(FOLDER_PROJECT, 'codex')).toEqual([])

    const fresh = new FixtureJournal('codex')
    const fTurn = fresh.turn('turn-9', { state: 'running', startedAt: BASE })
    fresh.prompt('prompt-turn-9', fTurn)
    fresh.command('call-f9', fTurn, 'success')
    fresh.turn('turn-9', { state: 'completed', outcome: 'success' })
    journal.setItems(fresh.items)
    observe(SESSION, journal)
    await observe.settled(SESSION)
    const after = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(after).map((event) => event.outcome)).toEqual(['success'])
    for (const event of after) {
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
    journal.agent = 'claude'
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

describe('bounded coalescing and abort paths', () => {
  it('coalesces a burst of commits into one snapshot pass', async () => {
    await enable(FOLDER_PROJECT)
    const reads = journalConformanceReads('codex', 'success')
    observe(SESSION, journal)
    await observe.settled(SESSION)
    for (const items of reads) {
      journal.setItems(items)
      observe(SESSION, journal)
    }
    await observe.settled(SESSION)
    expect(snapshots).toBe(1)
    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(events).map((event) => event.outcome)).toContain('success')
  })

  it('recovers from a journal epoch restart and still records the turn', async () => {
    await enable(FOLDER_PROJECT)
    const reads = journalConformanceReads('codex', 'success')
    await offer(reads.slice(0, 1))
    journal.epoch = 'epoch-2'
    journal.setItems([])
    observe(SESSION, journal)
    await observe.settled(SESSION)
    const fresh = new FixtureJournal('codex')
    const fTurn = fresh.turn('turn-9', { state: 'running', startedAt: BASE })
    fresh.prompt('prompt-turn-9', fTurn)
    fresh.command('call-f9', fTurn, 'success')
    fresh.turn('turn-9', { state: 'completed', outcome: 'success' })
    journal.setItems(fresh.items)
    observe(SESSION, journal)
    await observe.settled(SESSION)
    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(events).map((event) => event.outcome)).toContain('success')
  })

  it('never attributes rows when the provider switches during the gate wait', async () => {
    await enable(FOLDER_PROJECT)
    const claude = folderRecord('claude')
    let recordReads = 0
    const gated = observedJournalTraces({
      service: () => service,
      record: () => (++recordReads <= 1 ? record : claude)
    })
    journal.setItems(journalConformanceReads('codex', 'success').at(-1) ?? [])
    gated(SESSION, journal)
    await gated.settled(SESSION)
    expect(snapshots).toBe(0)
    expect(await stored(FOLDER_PROJECT, 'codex')).toEqual([])
  })

  it('reports off with no evidence once the grant no longer observes', async () => {
    await enable(FOLDER_PROJECT)
    now = BASE + 60_000
    const reads = journalConformanceReads('codex', 'success')
    await offer(reads)
    const items = reads.at(-1) ?? []
    const turnItem = items.find((item) => readAgentJournalTurn(item.body) !== null)
    await service.stopCollecting(FOLDER_PROJECT, 'codex')
    const trace = await chatTurnTraces({ service: () => service, record: () => record })(SESSION, {
      turnId: 'turn-1',
      journalItemId: turnItem?.itemId ?? '',
      since: BASE
    })
    expect(trace).toEqual({ state: 'off', evidence: [] })
  })
})

describe('provider parity from stored ordinary chats', () => {
  it('matches the turn outcome the shared summarizer reads from each provider', async () => {
    for (const agent of ['codex', 'claude'] as const) {
      record = folderRecord(agent)
      // Distinct journal per agent: fixture item identities overlap across providers, and
      // reusing one journal would (correctly) withhold the second agent's rows as already
      // created before its boundary.
      journal = new FakeJournal()
      journal.agent = agent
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

describe('one switched journal under both grants', () => {
  it('collects each stretch only for its proven agent, never copied or prior rows', async () => {
    await enable(FOLDER_PROJECT)
    await enable(FOLDER_PROJECT, { agent: 'claude' })

    const parent = new FixtureJournal('claude')
    const pTurn = parent.turn('turn-0', { state: 'running', startedAt: BASE })
    parent.prompt('prompt-turn-0', pTurn)
    parent.command('call-p0', pTurn, 'success')
    parent.turn('turn-0', { state: 'completed', outcome: 'success' })
    parent.write(
      { provider: 'quirky', clientMessageId: 'switch-fork' },
      {
        kind: 'switch',
        fromAgent: 'claude',
        toAgent: 'codex',
        fromSegmentId: 'seg-0',
        toSegmentId: 'seg-1',
        resumed: false,
        permission: null,
        handoff: { state: 'pending' },
        origin: 'fork'
      }
    )

    const codexPart = new FixtureJournal('codex')
    const cTurn = codexPart.turn('turn-1', { state: 'running', startedAt: BASE })
    codexPart.prompt('prompt-turn-1', cTurn)
    codexPart.command('call-c1', cTurn, 'success')
    codexPart.turn('turn-1', { state: 'completed', outcome: 'success' })
    codexPart.write(
      { provider: 'quirky', clientMessageId: 'switch-2' },
      {
        kind: 'switch',
        fromAgent: 'codex',
        toAgent: 'claude',
        fromSegmentId: 'seg-1',
        toSegmentId: 'seg-2',
        resumed: false,
        permission: null,
        handoff: { state: 'pending' },
        origin: 'switch'
      }
    )
    const codexTool = codexPart.items.find(
      (item) => item.body.kind === 'tool-call' && item.body.callId === 'call-c1'
    )
    expect(codexTool).toBeDefined()

    const claudePart = new FixtureJournal('claude')
    const lTurn = claudePart.turn('turn-2', { state: 'running', startedAt: BASE })
    claudePart.prompt('prompt-turn-2', lTurn)
    claudePart.command('call-l2', lTurn, 'success')
    claudePart.turn('turn-2', { state: 'completed', outcome: 'success' })

    const merged = [...parent.items, ...codexPart.items, ...claudePart.items]
    merged.forEach((item, index) => {
      item.sequence = index + 2
    })
    journal.agent = 'claude'

    const throughCodex = merged.slice(0, parent.items.length + codexPart.items.length)
    record = folderRecord('codex')
    observe(SESSION, journal)
    await observe.settled(SESSION)
    journal.setItems(throughCodex)
    observe(SESSION, journal)
    await observe.settled(SESSION)

    const codexEvents = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(codexEvents).map((event) => event.outcome)).toEqual(['success'])
    expect(await stored(FOLDER_PROJECT, 'claude')).toEqual([])

    record = folderRecord('claude')
    observe(SESSION, journal)
    await observe.settled(SESSION)
    journal.setItems(merged)
    observe(SESSION, journal)
    await observe.settled(SESSION)

    const claudeEvents = await stored(FOLDER_PROJECT, 'claude')
    // Only turn-2: the copied parent turn and the prior Codex stretch stay out of this scope.
    expect(turnSettlements(claudeEvents).map((event) => event.outcome)).toEqual(['success'])
    expect(await stored(FOLDER_PROJECT, 'codex')).toHaveLength(codexEvents.length)

    // A later revision of a Codex row offered under the Claude record resurrects nothing.
    const bumped = merged.map((item) =>
      item.itemId === codexTool?.itemId ? { ...item, revision: item.revision + 1 } : item
    )
    journal.setItems(bumped)
    observe(SESSION, journal)
    await observe.settled(SESSION)
    const claudeAfter = await stored(FOLDER_PROJECT, 'claude')
    expect(claudeAfter).toHaveLength(claudeEvents.length)
    expect(turnSettlements(claudeAfter)).toHaveLength(1)
  })
})

describe('creation-boundary eligibility', () => {
  it('withholds a pre-grant row later revised to a newer timestamp, same provider', async () => {
    const reads = journalConformanceReads('codex', 'success')
    journal.setItems(reads[0] ?? [])
    now = BASE + 4500
    await enable(FOLDER_PROJECT)
    observe(SESSION, journal)
    await observe.settled(SESSION)

    const revised = (reads[0] ?? []).map((item) => ({
      ...item,
      revision: item.revision + 1,
      observedAt: BASE + 9000
    }))
    journal.setItems(revised)
    observe(SESSION, journal)
    await observe.settled(SESSION)
    expect(await stored(FOLDER_PROJECT, 'codex')).toEqual([])
  })

  it('restart re-bases the boundary and still progresses genuinely new rows', async () => {
    await enable(FOLDER_PROJECT)
    await offer(journalConformanceReads('codex', 'success'))

    const restarted = observedJournalTraces({
      service: () => service,
      record: () => record
    })
    restarted(SESSION, journal)
    await restarted.settled(SESSION)

    const fresh = new FixtureJournal('codex')
    const fTurn = fresh.turn('turn-9', { state: 'running', startedAt: BASE })
    fresh.prompt('prompt-turn-9', fTurn)
    fresh.command('call-f9', fTurn, 'success')
    fresh.turn('turn-9', { state: 'completed', outcome: 'success' })
    journal.setItems(fresh.items)
    restarted(SESSION, journal)
    await restarted.settled(SESSION)

    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(events).map((event) => event.outcome)).toEqual(['success', 'success'])
  })

  it('withholds an oversized pre-existing journal and still progress new rows', async () => {
    await enable(FOLDER_PROJECT)
    const oversized = Array.from({ length: 17_000 }, (_, index) => ({
      itemId: `bulk-${index}`,
      revision: 1,
      body: { kind: 'status' as const, text: 'bulk' },
      sequence: index + 1,
      observedAt: BASE + 2000,
      turnScope: { kind: 'thread' as const }
    }))
    journal.setItems(oversized)
    observe(SESSION, journal)
    await observe.settled(SESSION)
    expect(await stored(FOLDER_PROJECT, 'codex')).toEqual([])

    const fresh = new FixtureJournal('codex')
    const fTurn = fresh.turn('turn-9', { state: 'running', startedAt: BASE })
    fresh.prompt('prompt-turn-9', fTurn)
    fresh.command('call-f9', fTurn, 'success')
    fresh.turn('turn-9', { state: 'completed', outcome: 'success' })
    journal.setItems([...oversized, ...fresh.items])
    observe(SESSION, journal)
    await observe.settled(SESSION)
    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(events).map((event) => event.outcome)).toEqual(['success'])
  })
})

describe('first granted commit and switch-in placement', () => {
  it('collects a complete turn on its final commit with no extra commit', async () => {
    await enable(FOLDER_PROJECT)
    const reads = journalConformanceReads('codex', 'success')
    observe(SESSION, journal)
    await observe.settled(SESSION)
    journal.setItems(reads.at(-1) ?? [])
    observe(SESSION, journal)
    await observe.settled(SESSION)
    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(events).map((event) => event.outcome)).toEqual(['success'])
  })

  it('places post-switch work when the switch row predates the Claude boundary', async () => {
    await enable(FOLDER_PROJECT)
    await enable(FOLDER_PROJECT, { agent: 'claude' })

    const codexPart = new FixtureJournal('codex')
    const cTurn = codexPart.turn('turn-1', { state: 'running', startedAt: BASE })
    codexPart.prompt('prompt-turn-1', cTurn)
    codexPart.command('call-c1', cTurn, 'success')
    codexPart.turn('turn-1', { state: 'completed', outcome: 'success' })
    codexPart.write(
      { provider: 'quirky', clientMessageId: 'switch-1' },
      {
        kind: 'switch',
        fromAgent: 'codex',
        toAgent: 'claude',
        fromSegmentId: 'seg-1',
        toSegmentId: 'seg-2',
        resumed: false,
        permission: null,
        handoff: { state: 'pending' },
        origin: 'switch'
      }
    )
    const claudePart = new FixtureJournal('claude')
    const lTurn = claudePart.turn('turn-2', { state: 'running', startedAt: BASE })
    claudePart.prompt('prompt-turn-2', lTurn)
    claudePart.command('call-l2', lTurn, 'success')
    claudePart.turn('turn-2', { state: 'completed', outcome: 'success' })

    const merged = [...codexPart.items, ...claudePart.items]
    merged.forEach((item, index) => {
      item.sequence = index + 2
    })
    journal.agent = 'codex'

    record = folderRecord('codex')
    observe(SESSION, journal)
    await observe.settled(SESSION)
    journal.setItems(codexPart.items)
    observe(SESSION, journal)
    await observe.settled(SESSION)
    const codexEvents = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(codexEvents).map((event) => event.outcome)).toEqual(['success'])

    record = folderRecord('claude')
    observe(SESSION, journal)
    await observe.settled(SESSION)
    journal.setItems(merged)
    observe(SESSION, journal)
    await observe.settled(SESSION)

    const claudeEvents = await stored(FOLDER_PROJECT, 'claude')
    expect(turnSettlements(claudeEvents).map((event) => event.outcome)).toEqual(['success'])
    expect(await stored(FOLDER_PROJECT, 'codex')).toHaveLength(codexEvents.length)
  })
})

describe('boundary candidate consumption', () => {
  it('collects the first authorized turn on the commit that completes it', async () => {
    // An attach-time commit while ungranted rolls the head the candidate freezes from.
    observe(SESSION, journal)
    await observe.settled(SESSION)
    await enable(FOLDER_PROJECT)

    const reads = journalConformanceReads('codex', 'success')
    journal.setItems(reads.at(-1) ?? [])
    observe(SESSION, journal)
    await observe.settled(SESSION)

    const events = await stored(FOLDER_PROJECT, 'codex')
    expect(turnSettlements(events).map((event) => event.outcome)).toEqual(['success'])
  })

  it('never throws into commit delivery when the journal cursor fails', async () => {
    const logged: string[] = []
    const fragile = observedJournalTraces({
      service: () => service,
      record: () => record,
      log: (message) => logged.push(message)
    })
    const original = journal.cursor.bind(journal)
    journal.cursor = () => {
      throw new Error('cursor exploded with private detail')
    }
    try {
      expect(() => fragile(SESSION, journal)).not.toThrow()
    } finally {
      journal.cursor = original
    }
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('(Error)')
    expect(logged[0]).not.toContain('private detail')
  })
})

describe('attempts as the journal adapter names them', () => {
  const turn = (agent: 'codex' | 'claude', id: string): AgentJournalRenderItem[] => {
    const part = new FixtureJournal(agent)
    const item = part.turn(id, { state: 'running', startedAt: BASE })
    part.prompt(`prompt-${id}`, item)
    part.command(`call-${id}`, item, 'success')
    part.turn(id, { state: 'completed', outcome: 'success' })
    return part.items
  }
  const switchRow = (
    id: string,
    to: 'codex' | 'claude',
    toSegmentId: string,
    fields: { resumed?: boolean; origin?: 'switch' | 'fork' } = {}
  ): AgentJournalRenderItem[] => {
    const part = new FixtureJournal(to)
    part.write(
      { provider: 'quirky', clientMessageId: id },
      {
        kind: 'switch',
        fromAgent: fields.origin === 'fork' ? to : to === 'codex' ? 'claude' : 'codex',
        toAgent: to,
        fromSegmentId:
          fields.origin === 'fork' ? toSegmentId : to === 'codex' ? 'seg-claude' : 'seg-codex',
        toSegmentId,
        resumed: fields.resumed ?? false,
        permission: null,
        handoff: { state: 'pending' },
        origin: fields.origin ?? 'switch'
      }
    )
    return part.items
  }
  const commit = async (
    items: readonly AgentJournalRenderItem[],
    producer = observe
  ): Promise<void> => {
    journal.setItems([...journal.items, ...items])
    producer(SESSION, journal)
    await producer.settled(SESSION)
  }
  const settledIn = async (agent: string): Promise<string[]> =>
    turnSettlements(await stored(FOLDER_PROJECT, agent)).map((event) => event.scope.attempt)

  it('goes on collecting in the first attempt once the chat resumes the one granted agent', async () => {
    await enable(FOLDER_PROJECT)
    await commit([])
    await commit(turn('codex', 'turn-1'))
    record = folderRecord('claude')
    await commit([...switchRow('switch-1', 'claude', 'seg-claude'), ...turn('claude', 'turn-2')])
    record = folderRecord('codex')
    await commit(switchRow('switch-2', 'codex', 'seg-codex', { resumed: true }))
    await commit(turn('codex', 'turn-3'))

    const attempts = await settledIn('codex')
    expect(attempts).toHaveLength(2)
    expect(new Set(attempts).size).toBe(1)
  })

  it('keeps a cleared chat in the attempt its /clear began after a restart', async () => {
    await enable(FOLDER_PROJECT)
    await commit([])
    await commit(turn('codex', 'turn-1'))
    const cleared = new FixtureJournal('codex')
    cleared.write(
      { provider: 'quirky', clientMessageId: 'clear-1' },
      {
        kind: 'status',
        text: 'Cleared',
        contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: BASE }
      }
    )
    await commit([...cleared.items, ...turn('codex', 'turn-2')])

    const restarted = observedJournalTraces({ service: () => service, record: () => record })
    await commit([], restarted)
    await commit(turn('codex', 'turn-3'), restarted)

    const [before, after, later] = await settledIn('codex')
    expect(after).not.toBe(before)
    expect(later).toBe(after)
  })

  it('collects a fork of a fork from its own first turn on', async () => {
    await enable(FOLDER_PROJECT)
    await commit([])
    const opening = new FixtureJournal('codex')
    opening.write(
      { provider: 'quirky', clientMessageId: 'fork' },
      { kind: 'fork', fromSessionId: 'parent-session' }
    )
    await commit([
      ...opening.items,
      ...turn('codex', 'turn-copied-1'),
      ...switchRow('switch-1', 'codex', 'seg-parent', { origin: 'fork' }),
      ...turn('codex', 'turn-copied-2'),
      ...switchRow('switch-2', 'codex', 'seg-own', { origin: 'fork' })
    ])
    await commit(turn('codex', 'turn-own'))

    expect(await settledIn('codex')).toHaveLength(1)
  })

  it('offers Observe nothing it refuses in an ordinary chat', async () => {
    await enable(FOLDER_PROJECT)
    await offer(journalConformanceReads('codex', 'success'))

    const { scopes } = await service.status(FOLDER_PROJECT)
    expect(scopes.map(({ lost }) => lost?.refused)).toEqual([0])
  })
})
