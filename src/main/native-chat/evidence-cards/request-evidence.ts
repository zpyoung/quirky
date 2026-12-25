// What a chat's own rows say about each request of the person: its checks, the work handed to other
// agents and how the agent's run stands. Nothing is collected or kept for a card.

import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type { AgentJournalTurnLifecycle } from '../../../shared/agent-session-journal-types'
import type {
  DelegatedTask,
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
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'
import type { RequestTurns } from '../check-plan/user-requests'

export type RequestEvidence = { checks: VerificationChecklist | null; standing: RequestStanding }

const BACKGROUND_STATES: Record<NativeChatBackgroundTaskBlock['state'], NativeChatSubagentState> = {
  working: 'working',
  monitoring: 'working',
  waiting: 'idle',
  done: 'completed',
  blocked: 'failed',
  idle: 'stopped',
  unverifiable: 'unverifiable'
}

function delegatedIn(blocks: readonly NativeChatBlock[]): DelegatedTask[] {
  const agents = blocks
    .flatMap(namedSubagents)
    .map(({ id, label, state, tokens, startedAt, settledAt }) => ({
      id,
      label,
      state: normalizeSubagentState(state),
      ...(tokens === undefined ? {} : { tokens }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(settledAt === undefined ? {} : { settledAt })
    }))
  const background = backgroundTaskBlocks(blocks)
    .filter(({ kind }) => kind === 'agent' || kind === 'workflow')
    .map(({ taskId, label, state, tokens }) => ({
      id: taskId,
      label,
      state: BACKGROUND_STATES[state] ?? 'unverifiable',
      ...(tokens === undefined ? {} : { tokens })
    }))
  return [...agents, ...background]
}

function agentStanding({ state, outcome }: AgentJournalTurnLifecycle): RequestStanding['agent'] {
  switch (state) {
    case 'running':
      return 'working'
    case 'interrupted':
      return 'stopped'
    case 'completed':
      return outcome === 'failure' ? 'failed' : outcome === 'cancellation' ? 'stopped' : 'finished'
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
  if (known?.startedAt === undefined || read.startedAt === undefined) {
    return read
  }
  const isSameRun = read.startedAt === known.startedAt
  const reopens = isSameRun && ENDED.includes(known.state) && !ENDED.includes(read.state)
  return read.startedAt < known.startedAt || reopens ? known : read
}

/** `read` without what is older than what was `known`, for records that come out of order. */
export function laterEvidence(known: RequestEvidence, read: RequestEvidence): RequestEvidence {
  const before = new Map(known.standing.delegated.map((task) => [task.id, task]))
  return {
    checks: laterChecks(known.checks, read.checks),
    standing: {
      ...read.standing,
      delegated: read.standing.delegated.map((task) => laterTask(before.get(task.id), task))
    }
  }
}

/** Nothing more is read for a request the person has left, so what still ran has no result here. */
function leftBehind({ checks, standing }: RequestEvidence): RequestEvidence {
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
      followed: false,
      delegated: standing.delegated.map((task) =>
        task.state === 'working' || task.state === 'idle'
          ? { ...task, state: 'unverifiable' as const }
          : task
      )
    }
  }
}

/** The evidence of each of `requests`, by request. */
export function requestEvidence(
  journal: Pick<TurnObserverJournal, 'visitItemsWithLinkage'>,
  requests: readonly RequestTurns[]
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
    if (body.kind === 'status' && body.presentation === VERIFICATION_CHECKS_PRESENTATION) {
      checklists[at] = laterChecks(
        checklists[at] ?? null,
        readVerificationChecklist(body.checklist)
      )
    } else if (body.kind === 'message' && isRootAgentJournalItem(attribution)) {
      for (const task of delegatedIn(body.blocks)) {
        delegated[at]?.set(task.id, task)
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
          followed: true
        }
      }
      return [id, at === requests.length - 1 ? evidence : leftBehind(evidence)]
    })
  )
}
