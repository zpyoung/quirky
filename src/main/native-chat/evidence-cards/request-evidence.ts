// What a chat's own rows say about each request of the person: its checks, the work handed to other
// agents and how the agent's run stands. Nothing is collected or kept for a card.

import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type {
  AgentJournalItemBody,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../../shared/agent-session-turn-record'
import { agentTurnVerdict } from '../../../shared/agent-turn-outcome'
import type {
  DelegatedTask,
  RequestEnding,
  RequestStanding
} from '../../../shared/harness-bridge/report-templates/request-progress'
import { NOT_FOLLOWED } from '../../../shared/harness-bridge/report-templates/recorded-checks'
import { backgroundTaskBlocks } from '../../../shared/native-chat-background-task-row'
import { namedSubagents } from '../../../shared/native-chat-subagent-items'
import { normalizeSubagentState } from '../../../shared/native-chat-subagent-summary'
import type {
  NativeChatBackgroundTaskBlock,
  NativeChatBlock,
  NativeChatSubagentState
} from '../../../shared/native-chat-types'
import {
  readVerificationChecklist,
  VERIFICATION_CHECKS_PRESENTATION,
  type VerificationChecklist
} from '../../../shared/verification-checklist'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'
import type { RequestTurns } from '../check-plan/user-requests'

export type RequestEvidence = { checks: VerificationChecklist | null; standing: RequestStanding }

/** The latest that each row said at any time, by its key: a row that is written over with something
 *  older still counts for what it said before. */
export type LatestRecords = Map<string, RowRecords>
type RowRecords = { checks: VerificationChecklist | null; delegated: Map<string, DelegatedTask> }

const HISTORY_PAGE = 256

const BACKGROUND_STATES: Record<NativeChatBackgroundTaskBlock['state'], NativeChatSubagentState> = {
  working: 'working',
  monitoring: 'working',
  waiting: 'idle',
  done: 'completed',
  blocked: 'failed',
  idle: 'stopped',
  unverifiable: 'unverifiable'
}

/** Which run of a task a record is about, and when that ended. */
const runOf = ({
  tokens,
  startedAt,
  settledAt
}: Pick<DelegatedTask, 'tokens' | 'startedAt' | 'settledAt'>) => ({
  ...(tokens === undefined ? {} : { tokens }),
  ...(startedAt === undefined ? {} : { startedAt }),
  ...(settledAt === undefined ? {} : { settledAt })
})

function delegatedIn(blocks: readonly NativeChatBlock[]): DelegatedTask[] {
  const agents = blocks.flatMap(namedSubagents).map((agent) => ({
    id: agent.id,
    label: agent.label,
    state: normalizeSubagentState(agent.state),
    ...runOf(agent)
  }))
  const background = backgroundTaskBlocks(blocks)
    .filter(({ kind }) => kind === 'agent' || kind === 'workflow')
    .map((task) => ({
      id: task.taskId,
      label: task.label,
      state: BACKGROUND_STATES[task.state] ?? 'unverifiable',
      ...runOf(task)
    }))
  return [...agents, ...background]
}

/** The chat reads how a turn ended by the same rule, and draws one without a verdict as done. */
function agentStanding(turn: AgentJournalTurnLifecycle): RequestStanding['agent'] {
  const { state } = turn
  if (state === 'running') {
    return 'working'
  }
  switch (agentTurnVerdict({ state, outcome: readAgentJournalTurnOutcome(turn) })) {
    case 'success':
    case null:
      return 'finished'
    case 'failure':
      return 'failed'
    case 'cancellation':
    case 'superseded':
      return 'stopped'
    case 'interruption':
      return 'interrupted'
    default:
      return 'lost'
  }
}

function laterChecks(
  known: VerificationChecklist | null,
  read: VerificationChecklist | null
): VerificationChecklist | null {
  return read && (!known || read.checkedAt >= known.checkedAt) ? read : known
}

const ENDED: readonly NativeChatSubagentState[] = ['completed', 'failed', 'stopped']

function laterTask(known: DelegatedTask | undefined, read: DelegatedTask): DelegatedTask {
  if (!known) {
    return read
  }
  const isOlderRun =
    known.startedAt !== undefined &&
    read.startedAt !== undefined &&
    read.startedAt < known.startedAt
  // A record that names no start belongs to the run that is known.
  const isSameRun = read.startedAt === undefined || read.startedAt === known.startedAt
  const reopens = isSameRun && ENDED.includes(known.state) && !ENDED.includes(read.state)
  return isOlderRun || reopens ? known : read
}

/** What `body` says about checks and delegated work, or null for a row about something else. */
function recordsIn(body: AgentJournalItemBody): RowRecords | null {
  if (body.kind === 'status' && body.presentation === VERIFICATION_CHECKS_PRESENTATION) {
    return { checks: readVerificationChecklist(body.checklist), delegated: new Map() }
  }
  const tasks = body.kind === 'message' ? delegatedIn(body.blocks) : []
  return tasks.length === 0
    ? null
    : { checks: null, delegated: new Map(tasks.map((task) => [task.id, task])) }
}

/** The latest records of one row, now that it says `body`. */
function noteRow(
  latest: LatestRecords,
  itemId: string,
  body: AgentJournalItemBody
): RowRecords | null {
  const read = recordsIn(body)
  if (!read) {
    return null
  }
  const known = latest.get(itemId)
  const noted: RowRecords = {
    checks: laterChecks(known?.checks ?? null, read.checks),
    delegated: new Map(
      [...read.delegated].map(([id, task]) => [id, laterTask(known?.delegated.get(id), task)])
    )
  }
  latest.set(itemId, noted)
  return noted
}

/** The latest records of the rows written since a person's newest message, from the journal's own
 *  history: a host that just opened the chat drops the same late records as the one before it. */
export function recordsSinceNewestRequest(
  journal: Pick<AgentSessionJournal, 'cursor' | 'item' | 'readSince'>,
  requests: readonly RequestTurns[]
): LatestRecords {
  const latest: LatestRecords = new Map()
  const [opening] = requests.at(-1)?.turns ?? []
  let from = opening && journal.item(opening.itemId)?.sequence
  while (from !== undefined) {
    const page = journal.readSince({ epoch: journal.cursor().epoch, sequence: from }, HISTORY_PAGE)
    const rows = page.ok ? page.rows : []
    for (const row of rows) {
      for (const write of row.kind === 'lifecycle-batch' ? row.mutations : [row]) {
        if (write.kind === 'item') {
          noteRow(latest, write.itemId, write.body)
        }
      }
    }
    from = rows.length < HISTORY_PAGE ? undefined : rows.at(-1)?.seq
  }
  return latest
}

/** Nothing more is read for a request that ended, so what still ran has no result here. */
export function leftBehind(
  { checks, standing }: RequestEvidence,
  ended: RequestEnding
): RequestEvidence {
  return {
    checks: checks && {
      ...checks,
      items: checks.items.map((item) =>
        item.status === 'pending'
          ? { ...item, status: 'unavailable' as const, reason: NOT_FOLLOWED }
          : item
      )
    },
    standing: {
      ...standing,
      ended,
      delegated: standing.delegated.map((task) =>
        task.state === 'working' || task.state === 'idle'
          ? { ...task, state: 'unverifiable' as const }
          : task
      )
    }
  }
}

/** The evidence of each of `requests`, by request. `latest` is brought up to date with it. */
export function requestEvidence(
  journal: Pick<TurnObserverJournal, 'visitItemsWithLinkage'>,
  requests: readonly RequestTurns[],
  latest: LatestRecords
): Map<string, RequestEvidence> {
  const positions = new Map(
    requests.flatMap(({ turns }, at) => turns.map(({ itemId }) => [itemId, at] as const))
  )
  const checklists: (VerificationChecklist | null)[] = requests.map(() => null)
  const delegated = requests.map(() => new Map<string, DelegatedTask>())
  let newest = -1
  journal.visitItemsWithLinkage((itemId, _sequence, body, attribution) => {
    newest = positions.get(itemId) ?? newest
    const { turnScope } = attribution
    const at = (turnScope?.kind === 'turn' ? positions.get(turnScope.turnItemId) : null) ?? newest
    if (at < 0) {
      return
    }
    const records = noteRow(latest, itemId, body)
    checklists[at] = laterChecks(checklists[at] ?? null, records?.checks ?? null)
    if (records && isRootAgentJournalItem(attribution)) {
      for (const task of records.delegated.values()) {
        delegated[at]?.set(task.id, laterTask(delegated[at].get(task.id), task))
      }
    }
  })
  return new Map(
    requests.map(({ id, turns }, at) => {
      const last = turns.at(-1)
      const evidence: RequestEvidence = {
        // A list that says the same is not written again, so it can stand with an earlier request.
        checks: checklists.slice(0, at + 1).findLast((each) => each !== null) ?? null,
        standing: {
          agent: last ? agentStanding(last.turn) : 'lost',
          delegated: [...(delegated[at]?.values() ?? [])],
          ended: null
        }
      }
      return [id, at === requests.length - 1 ? evidence : leftBehind(evidence, 'new-message')]
    })
  )
}
