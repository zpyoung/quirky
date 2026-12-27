// FAB-87: the shared summarizer and matcher findings, not just the events, agree across
// Codex, Claude and a synthetic Pi-shaped peer on the same stories. Each journal agent is read
// through the portable memory store with shuffled, duplicated and mixed-version delivery, so
// parity is proven over read-back history rather than the adapter's first answer.
import { describe, expect, it } from 'vitest'
import {
  createMemoryTrajectory,
  isTrajectoryUnknown,
  projectTrajectory,
  type TrajectoryEvent,
  type TrajectoryHistoryPage
} from '../../packages/plugin-sdk/trajectory'
import type { AgentJournalRenderItem } from '../agent-session-journal-types'
import { trajectoryProgressFindings } from '../fork-loops/loop-trajectory-progress'
import { scopedAttemptSummaries } from '../trajectory-history'
import { CONFORMANCE_SCENARIOS, type ConformanceScenario } from './adapter-conformance'
import {
  FIXTURE_CHAT,
  FixtureJournal,
  journalConformanceReads
} from './journal-conformance-fixtures'
import { readJournalTrajectory } from './journal-trajectory'
import { JOURNAL_TRAJECTORY_AGENTS, type JournalTrajectoryAgent } from './journal-trajectory-types'

const scope = {
  project: '/Users/sam/work/parity',
  host: 'local',
  session: FIXTURE_CHAT,
  run: 'run-1'
}

function eventsOf(
  agent: JournalTrajectoryAgent,
  items: AgentJournalRenderItem[]
): TrajectoryEvent[] {
  return readJournalTrajectory({
    scope,
    epoch: 'epoch-1',
    items,
    history: { from: 'start', agent }
  }).events
}

function storyEvents(agent: JournalTrajectoryAgent, name: ConformanceScenario['name']) {
  const reads = journalConformanceReads(agent, name)
  return eventsOf(agent, reads.at(-1) ?? [])
}

async function readBack(events: readonly TrajectoryEvent[]): Promise<TrajectoryEvent[]> {
  const memory = createMemoryTrajectory()
  const shuffled = events.toReversed()
  await memory.accept([
    ...shuffled,
    ...events.slice(0, 1),
    { ...events[0], id: 'junk-v2', version: 2 }
  ])
  const coverage = await memory.coverage()
  expect(coverage.skipped).toBe(1)
  const { project, host } = events[0].scope
  const held: TrajectoryEvent[] = []
  let cursor: string | null = null
  for (;;) {
    const page: TrajectoryHistoryPage = await memory.history.read({
      project,
      host,
      cursor,
      limit: 2
    })
    if (page.status === 'reset') {
      throw new Error(`history reset: ${page.reason}`)
    }
    held.push(...page.events)
    cursor = page.cursor
    if (!page.more) {
      break
    }
  }
  return held
}

const outcomeText = (value: unknown): string =>
  isTrajectoryUnknown(value) ? 'unknown' : String(value)

function findingsOf(events: readonly TrajectoryEvent[]) {
  const graph = projectTrajectory(events)
  const first = events[0]
  const summaries = scopedAttemptSummaries(events, {
    project: first.scope.project,
    host: first.scope.host
  }).summaries
  const nested = summaries.filter(
    ({ origin }) => !isTrajectoryUnknown(origin) && 'parent' in origin
  )
  const topLevel = summaries.filter(
    ({ origin }) => isTrajectoryUnknown(origin) || !('parent' in origin)
  )
  return {
    turnOutcomes: events
      .filter(
        (event): event is Extract<TrajectoryEvent, { type: 'settlement' }> =>
          event.type === 'settlement' && event.target === 'turn'
      )
      .map((event) => outcomeText(event.outcome))
      .sort(),
    graphOutcomes: graph.attempts.map(({ outcome }) => outcomeText(outcome)).sort(),
    summaryOutcomes: summaries.map(({ outcome }) => outcomeText(outcome)).sort(),
    parentOutcomes: topLevel.map(({ outcome }) => outcomeText(outcome)).sort(),
    childOutcomes: nested.map(({ outcome }) => outcomeText(outcome)).sort(),
    failedTools: graph.attempts.flatMap(({ nodes }) =>
      nodes.filter((node) => node.type === 'tool' && node.outcome === 'failure')
    ).length,
    patterns: trajectoryProgressFindings(events, { scope: 'parity-scope' })
      .findings.map(({ pattern }) => pattern)
      .sort()
  }
}

describe('summarizer and matcher findings parity across agents', () => {
  for (const scenario of CONFORMANCE_SCENARIOS) {
    it(`matches common findings on the ${scenario.name} story`, async () => {
      const byAgent = new Map<JournalTrajectoryAgent, ReturnType<typeof findingsOf>>()
      for (const agent of JOURNAL_TRAJECTORY_AGENTS) {
        const events = storyEvents(agent, scenario.name)
        expect(events.length).toBeGreaterThan(0)
        const held = await readBack(events)
        expect(new Set(held.map(({ id }) => id))).toEqual(new Set(events.map(({ id }) => id)))
        byAgent.set(agent, findingsOf(held))
      }
      const [codex, claude] = JOURNAL_TRAJECTORY_AGENTS.map((agent) => byAgent.get(agent))
      expect(claude?.graphOutcomes).toEqual(codex?.graphOutcomes)
      expect(claude?.summaryOutcomes).toEqual(codex?.summaryOutcomes)
      expect(claude?.patterns).toEqual(codex?.patterns)
    })
  }

  it('reads the success story as a success on both agents', async () => {
    for (const agent of JOURNAL_TRAJECTORY_AGENTS) {
      const held = await readBack(storyEvents(agent, 'success'))
      const found = findingsOf(held)
      // Real turn outcomes are proved by the turn settlement records themselves. The
      // graph attempt outcome stays honestly missing: journal capture settles turns,
      // never attempts, and no attempt ending is fabricated from them.
      expect(found.turnOutcomes).toEqual(['success'])
      expect(found.parentOutcomes).toEqual(['unknown'])
      // The child attempt's turns no journal records, so its ending stays honestly unknown.
      expect(found.childOutcomes).toEqual(['unknown'])
    }
  })

  it('reads an independent repeated-failure journal the same on both agents', () => {
    const found = JOURNAL_TRAJECTORY_AGENTS.map((agent) => {
      const journal = new FixtureJournal(agent)
      const turn = journal.turn('turn-fresh', {
        state: 'running',
        startedAt: Date.UTC(2026, 11, 24, 10)
      })
      journal.prompt('prompt-fresh', turn)
      for (const call of ['fresh-1', 'fresh-2', 'fresh-3']) {
        journal.command(call, turn, 'failure')
      }
      journal.turn('turn-fresh', { state: 'completed', outcome: 'failure' })
      const events = eventsOf(agent, journal.items)
      return { findings: findingsOf(events), events }
    })
    expect(found[0].findings.failedTools).toBe(3)
    expect(found[1].findings.failedTools).toBe(3)
    expect(found[0].findings.summaryOutcomes).toEqual(found[1].findings.summaryOutcomes)
    expect(found[0].findings.summaryOutcomes).not.toContain('success')
    expect(found[0].findings.turnOutcomes).toEqual(['failure'])
    expect(found[1].findings.turnOutcomes).toEqual(['failure'])
    expect(found[1].findings.patterns).toEqual(found[0].findings.patterns)
  })
})

describe('a synthetic Pi-shaped peer on the same repeated-failure story', () => {
  it('reaches the same failure finding without inventing command identity', () => {
    const peerEvent = (
      id: string,
      seconds: number,
      body: Record<string, unknown>
    ): TrajectoryEvent =>
      ({
        version: 1,
        id,
        revision: 1,
        source: { id: 'pi-peer', epoch: 'epoch-1', sequence: seconds },
        observedAt: new Date(Date.UTC(2026, 11, 24, 10, 0, seconds)).toISOString(),
        scope: {
          project: 'project-peer',
          host: 'local',
          objectiveRevision: 'obj-peer',
          session: 'session-peer',
          run: 'run-peer',
          attempt: 'attempt-peer',
          branch: null,
          turn: 'turn-peer'
        },
        actor: { kind: 'agent', id: 'main' },
        span: `span-${id}`,
        parentSpan: null,
        provenance: { producer: 'pi-peer', producerVersion: '1.7.2', basis: 'observed' },
        snapshot: { id: 'tree-peer', digest: 'e'.repeat(64) },
        coverage: { status: 'complete', missing: [] },
        ...body
        // SAFETY: the peer builder assembles validator-shaped bodies; the bridge re-validates.
      }) as unknown as TrajectoryEvent
    const failed = (id: string, seconds: number) =>
      peerEvent(id, seconds, {
        type: 'tool',
        phase: 'ended',
        call: `call-${id}`,
        name: 'Bash',
        outcome: 'failure',
        durationMs: 25
      })
    const events = [
      peerEvent('peer-launch', 1, {
        type: 'launch',
        agent: 'pi',
        model: { provider: 'peer', id: 'model-1' },
        origin: { kind: 'new' }
      }),
      failed('peer-f1', 2),
      failed('peer-f2', 3),
      failed('peer-f3', 4),
      peerEvent('peer-settled', 5, { type: 'settlement', target: 'attempt', outcome: 'failure' })
    ]

    const peer = findingsOf(events)
    expect(peer.summaryOutcomes).toEqual(['failure'])
    expect(peer.failedTools).toBe(3)
    // The peer proves three failures of one tool; no delivered event names the command, so
    // no identical-retry finding is earned from the tool name alone.
    expect(peer.patterns).toEqual([])

    const journal = findingsOf(storyEvents('codex', 'repeated-failure'))
    // Same recognised failure, distinct settlement kinds: the journal proves it at turn
    // scope only, the peer at attempt scope. Neither is upgraded into the other.
    expect(journal.turnOutcomes).toEqual(['failure'])
    expect(journal.summaryOutcomes).toEqual(['unknown'])
    expect(peer.summaryOutcomes).toEqual(['failure'])
    expect(journal.failedTools).toBe(peer.failedTools)
  })
})

describe('a settled turn followed by open work', () => {
  it('never lets the earlier turn success close the attempt on either agent', () => {
    for (const agent of JOURNAL_TRAJECTORY_AGENTS) {
      const journal = new FixtureJournal(agent)
      const settled = journal.turn('turn-settled', {
        state: 'running',
        startedAt: Date.UTC(2026, 11, 24, 10)
      })
      journal.prompt('prompt-settled', settled)
      journal.command('done-1', settled, 'success')
      journal.turn('turn-settled', { state: 'completed', outcome: 'success' })
      const open = journal.turn('turn-open', {
        state: 'running',
        startedAt: Date.UTC(2026, 11, 24, 10, 1)
      })
      journal.prompt('prompt-open', open)
      journal.command('done-2', open, 'success')
      const found = findingsOf(eventsOf(agent, journal.items))
      expect(found.turnOutcomes).toEqual(['success'])
      expect(found.parentOutcomes.length).toBeGreaterThan(0)
      expect(found.parentOutcomes.every((outcome) => outcome === 'unknown')).toBe(true)
      expect(found.summaryOutcomes).not.toContain('success')
    }
  })
})

describe('parity when metadata is absent or a child is still running', () => {
  it('reports unknown, never success, for a turn with no outcome row on either agent', () => {
    for (const agent of JOURNAL_TRAJECTORY_AGENTS) {
      const journal = new FixtureJournal(agent)
      const turn = journal.turn('turn-bare', {
        state: 'running',
        startedAt: Date.UTC(2026, 11, 24, 10)
      })
      journal.prompt('prompt-bare', turn)
      const findings = findingsOf(eventsOf(agent, journal.items))
      expect(findings.summaryOutcomes).toEqual(['unknown'])
      expect(findings.patterns).toEqual([])
    }
  })

  it('agrees while a child agent has not reported an outcome yet', () => {
    const early = JOURNAL_TRAJECTORY_AGENTS.map((agent) => {
      const reads = journalConformanceReads(agent, 'success')
      return findingsOf(eventsOf(agent, reads[0] ?? []))
    })
    expect(early[1].graphOutcomes).toEqual(early[0].graphOutcomes)
    expect(early[1].summaryOutcomes).toEqual(early[0].summaryOutcomes)
    expect(early[1].patterns).toEqual(early[0].patterns)
  })
})
