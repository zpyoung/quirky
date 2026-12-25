// What `readJournalTrajectory` reports from each agent's journal. Change it with the adapter.

import { CONFORMANCE_SIGNALS, type ConformanceSignal } from './adapter-conformance'
import { JOURNAL_TRAJECTORY_AGENTS, type JournalTrajectoryAgent } from './journal-trajectory-types'

/** Row schema versions this adapter reads. One chat can hold all three. */
const JOURNAL_VERSIONS = [2, 3, 4] as const
type JournalVersion = (typeof JOURNAL_VERSIONS)[number]

const JOURNAL_SIGNALS = [
  ...CONFORMANCE_SIGNALS,
  'agent-switch',
  'answer',
  'background-work',
  'check',
  'compaction',
  'context-reset',
  'fork',
  'provider-restart',
  'provider-retry',
  'rewind',
  'steer'
] as const
type JournalSignal = (typeof JOURNAL_SIGNALS)[number]

type JournalCoverageStatus = 'supported' | 'partial' | 'unknown'

type JournalCoverage = {
  provider: JournalTrajectoryAgent
  journalVersion: JournalVersion
  signal: JournalSignal
  status: JournalCoverageStatus
  /** Why it isn't fully supported. Null when it is. */
  reason: string | null
}

type Answer = readonly [status: JournalCoverageStatus, reason: string | null]

const SUPPORTED: Answer = ['supported', null]

const SHARED = {
  'tool-retry': ['unknown', 'calls_are_never_linked'],
  edit: ['partial', 'author_or_kind_of_change_unknown_and_folder_command_edits_missing'],
  'child-outcome': SUPPORTED,
  cost: ['unknown', 'not_in_journal'],
  'agent-switch': SUPPORTED,
  answer: ['partial', 'person_or_program_unknown'],
  'background-work': ['unknown', 'not_a_child_agent'],
  check: ['unknown', 'read_from_output_text'],
  'context-reset': SUPPORTED,
  fork: ['partial', 'needs_parent_from_host'],
  'provider-restart': ['unknown', 'not_in_journal'],
  'provider-retry': ['unknown', 'names_no_request'],
  rewind: ['partial', 'needs_boundary_from_host'],
  steer: ['unknown', 'not_a_journal_row']
} as const satisfies Partial<Record<JournalSignal, Answer>>

const COVERAGE: Record<JournalTrajectoryAgent, Record<JournalSignal, Answer>> = {
  codex: {
    ...SHARED,
    'turn-outcome': SUPPORTED,
    'tool-outcome': ['partial', 'some_failures_and_all_web_searches_unproven'],
    'tool-duration': ['partial', 'commands_only'],
    usage: ['unknown', 'only_context_size_recorded'],
    model: ['unknown', 'not_in_journal'],
    compaction: ['partial', 'one_per_turn_without_sizes']
  },
  claude: {
    ...SHARED,
    'turn-outcome': ['partial', 'an_idle_end_has_no_verdict'],
    'tool-outcome': ['partial', 'declined_and_stopped_calls_read_as_failures'],
    'tool-duration': ['unknown', 'not_in_journal'],
    usage: ['partial', 'last_response_input_until_context_report'],
    model: ['unknown', 'only_named_by_context_report'],
    compaction: ['partial', 'trigger_not_recorded']
  }
}

/** Version 2 rows come from hosts that kept turns in status rows. */
const VERSION_2: Partial<Record<JournalSignal, Answer>> = {
  'turn-outcome': ['partial', 'verdict_can_be_absent'],
  'child-outcome': ['partial', 'grouped_children_not_read']
}

export const JOURNAL_COVERAGE: readonly JournalCoverage[] = JOURNAL_TRAJECTORY_AGENTS.flatMap(
  (provider) =>
    JOURNAL_VERSIONS.flatMap((journalVersion) =>
      JOURNAL_SIGNALS.map((signal): JournalCoverage => {
        const older = journalVersion === 2 ? VERSION_2[signal] : undefined
        const [status, reason] = older ?? COVERAGE[provider][signal]
        return { provider, journalVersion, signal, status, reason }
      })
    )
)

/** The signals to pass to `checkAdapterConformance` as unsupported. */
export function unsupportedJournalSignals(
  provider: JournalTrajectoryAgent,
  journalVersion: JournalVersion
): ConformanceSignal[] {
  return CONFORMANCE_SIGNALS.filter((signal) =>
    JOURNAL_COVERAGE.some(
      (entry) =>
        entry.provider === provider &&
        entry.journalVersion === journalVersion &&
        entry.signal === signal &&
        entry.status === 'unknown'
    )
  )
}
