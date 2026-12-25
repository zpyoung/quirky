import { describe, expect, it } from 'vitest'
import { claudeToolBody } from '../../main/claude/claude-structured-item-translation'
import { codexJournalItem } from '../../main/codex/codex-structured-item-translation'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { AgentJournalRenderItem } from '../agent-session-journal-types'
import {
  checkAdapterConformance,
  claimedSignals,
  CONFORMANCE_SCENARIOS,
  CONFORMANCE_SIGNALS,
  type ConformanceScenario,
  type ConformanceSignal
} from './adapter-conformance'
import {
  FIXTURE_CHAT,
  FIXTURE_PRIVATE_TEXT,
  FixtureJournal,
  journalConformanceReads
} from './journal-conformance-fixtures'
import { JOURNAL_COVERAGE, unsupportedJournalSignals } from './journal-coverage'
import { readJournalTrajectory } from './journal-trajectory'
import { JOURNAL_TRAJECTORY_AGENTS, type JournalTrajectoryAgent } from './journal-trajectory-types'

const scope = {
  project: '/Users/sam/work/billing',
  host: 'local',
  session: FIXTURE_CHAT,
  run: 'run-1'
}

function eventsOf(agent: JournalTrajectoryAgent, items: AgentJournalRenderItem[]) {
  return readJournalTrajectory({
    scope,
    epoch: 'epoch-1',
    items,
    history: { from: 'start', agent }
  }).events
}

const readsOf = (agent: JournalTrajectoryAgent, name: ConformanceScenario['name']) =>
  journalConformanceReads(agent, name).map((items) => eventsOf(agent, items))

function check(
  agent: JournalTrajectoryAgent,
  scenario: ConformanceScenario,
  reads: readonly (readonly unknown[])[] = readsOf(agent, scenario.name)
) {
  return checkAdapterConformance({
    scenario,
    reads,
    unsupported: unsupportedJournalSignals(agent, 3),
    alsoCalls: agent === 'claude' ? ['edit', 'child-outcome'] : [],
    privateText: FIXTURE_PRIVATE_TEXT
  })
}

const failures = (findings: Awaited<ReturnType<typeof check>>) =>
  findings.flatMap(({ finding, status }) => (status === 'mismatch' ? [finding] : []))

const [success] = CONFORMANCE_SCENARIOS

/** Everyday rows that say less than the stories' rows do. */
function rowsWithGaps(agent: JournalTrajectoryAgent): AgentJournalRenderItem[] {
  const journal = new FixtureJournal(agent)
  const turn = journal.turn('turn-gaps', { state: 'running' })
  if (agent === 'codex') {
    journal.tool('search', turn, { name: 'web_search', input: null, state: 'completed' })
    journal.turn('turn-gaps', { state: 'completed', outcome: 'success' })
  } else {
    journal.tool('cut-short', turn, { name: 'Bash', input: null, state: 'failed' })
    journal.turn('turn-gaps', { state: 'completed' })
  }
  return journal.items
}

function incompleteSignals({ type, coverage }: TrajectoryEvent): ConformanceSignal[] {
  const lacks = (...fields: string[]) => fields.some((field) => coverage.missing.includes(field))
  switch (type) {
    case 'settlement':
      return lacks('outcome') ? ['turn-outcome'] : []
    case 'child':
      return lacks('outcome') ? ['child-outcome'] : []
    case 'edit':
      return lacks('author', 'change') ? ['edit'] : []
    case 'usage':
      return lacks('earlier_responses') ? ['usage'] : []
    case 'tool':
      return [
        ...(lacks('outcome') ? (['tool-outcome'] as const) : []),
        ...(lacks('duration_ms') ? (['tool-duration'] as const) : [])
      ]
    default:
      return []
  }
}

describe('journal adapter conformance', () => {
  it.each(
    CONFORMANCE_SCENARIOS.flatMap((scenario) =>
      JOURNAL_TRAJECTORY_AGENTS.map((agent) => ({ agent, scenario, name: scenario.name }))
    )
  )('$agent tells the $name story', async ({ agent, scenario }) => {
    const findings = await check(agent, scenario)
    expect(findings.filter(({ status }) => status === 'mismatch')).toEqual([])
    const unsupported = unsupportedJournalSignals(agent, 3)
    expect(
      findings.flatMap(({ signal, status }) => (signal && status === 'unknown' ? [signal] : []))
    ).toEqual(
      scenario.expectations.flatMap(({ signal }) => (unsupported.includes(signal) ? [signal] : []))
    )
  })

  it('claims exactly the signals the coverage matrix names', () => {
    for (const agent of JOURNAL_TRAJECTORY_AGENTS) {
      const events = CONFORMANCE_SCENARIOS.flatMap(({ name }) =>
        // Each story is its own chat here, so equal row keys don't merge.
        readsOf(agent, name)
          .flat()
          .map((event): TrajectoryEvent => ({ ...event, scope: { ...event.scope, project: name } }))
      )
      const covered = CONFORMANCE_SIGNALS.filter((signal) =>
        JOURNAL_COVERAGE.some(
          (entry) =>
            entry.provider === agent &&
            entry.journalVersion === 3 &&
            entry.signal === signal &&
            entry.status !== 'unknown'
        )
      )
      expect(claimedSignals(events)).toEqual(covered)
    }
  })

  it.each(JOURNAL_TRAJECTORY_AGENTS)('calls only what %s can leave out partial', (agent) => {
    const events = [
      ...CONFORMANCE_SCENARIOS.flatMap(({ name }) => readsOf(agent, name).flat()),
      ...eventsOf(agent, rowsWithGaps(agent))
    ]
    const unsupported = unsupportedJournalSignals(agent, 3)
    const incomplete = new Set(events.flatMap(incompleteSignals))
    expect(
      CONFORMANCE_SIGNALS.filter(
        (signal) => incomplete.has(signal) && !unsupported.includes(signal)
      )
    ).toEqual(
      CONFORMANCE_SIGNALS.filter((signal) =>
        JOURNAL_COVERAGE.some(
          (entry) =>
            entry.provider === agent &&
            entry.journalVersion === 3 &&
            entry.signal === signal &&
            entry.status === 'partial'
        )
      )
    )
  })
})

describe('the conformance check', () => {
  it('fails an adapter that gives a re-read fact a new id', async () => {
    const reads = readsOf('codex', 'success').map((events, read) =>
      events.map((event) => ({
        ...event,
        id: `${event.id}-${read}`,
        ...(event.type === 'tool' ? { call: `${event.call}-${read}` } : {})
      }))
    )
    expect(failures(await check('codex', success, reads))).toContain('calls')
  })

  it('fails an adapter whose content depends on when it read', async () => {
    const reads = readsOf('codex', 'success').map((events, read) =>
      events.map((event) => ({ ...event, scope: { ...event.scope, attempt: `read-${read}` } }))
    )
    expect(failures(await check('codex', success, reads))).toContain('stable-identity')
  })

  it('fails a claim about a signal the adapter calls unsupported', async () => {
    const reads = readsOf('claude', 'success').map((events) =>
      events.map((event) =>
        event.type === 'tool' && event.phase === 'ended' ? { ...event, durationMs: 0 } : event
      )
    )
    expect(failures(await check('claude', success, reads))).toEqual(['durations'])
  })

  it('fails private text in an identifier', async () => {
    const [[first]] = readsOf('codex', 'success')
    const findings = await checkAdapterConformance({
      scenario: success,
      reads: [[{ ...first, span: 'canary-value-in-output' }]],
      unsupported: CONFORMANCE_SIGNALS,
      privateText: FIXTURE_PRIVATE_TEXT
    })
    expect(failures(findings)).toEqual(['no-private-text'])
  })
})

describe('the fixtures', () => {
  const command = 'pnpm test --filter billing'

  it('hold the command rows Codex frames become', () => {
    const journal = new FixtureJournal('codex')
    journal.command('success', 'turn', 'success')
    journal.command('failure', 'turn', 'failure')
    const bodies = journal.items.map(({ body }) => body)
    const written = [
      { id: 'success', status: 'completed', exitCode: 0 },
      { id: 'failure', status: 'failed', exitCode: 1 }
    ].map(
      (frame) =>
        codexJournalItem({
          type: 'commandExecution',
          command,
          cwd: '/Users/sam/work/billing',
          durationMs: 1_250,
          aggregatedOutput: 'canary-value-in-output',
          ...frame
        }).body
    )
    expect(bodies).toEqual(
      written.map((body) => ({ ...body, output: expect.objectContaining({ truncated: false }) }))
    )
  })

  it('hold the tool rows Claude blocks become', () => {
    const journal = new FixtureJournal('claude')
    journal.command('success', 'turn', 'success')
    journal.command('failure', 'turn', 'failure')
    const written = ['success', 'failure'].map((id) =>
      claudeToolBody({
        tool: { id, name: 'Bash', input: { command } },
        result: { toolUseId: id, output: 'canary-value-in-output', failed: id === 'failure' }
      })
    )
    expect(journal.items.map(({ body }) => body)).toEqual(
      written.map((body) => ({ ...body, output: expect.objectContaining({ truncated: false }) }))
    )
  })
})
