// What an agent claimed by finishing a request's work, read from structured facts alone: how its
// turn ended, what it reported about single checks, and which test commands it ran.
//
// WHY PROSE IS NEVER READ: "all tests pass" can be a plan, a quote or a guess. A claim that was not
// made in a structured report is not known, and that is what a person is told.

import { z } from 'zod'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { readAgentJournalTurnOutcome } from '../../../shared/agent-session-turn-record'
import { recordedItemId } from '../../../shared/harness-bridge/report-templates/recorded-checks'
import { CLAIM_LIST_LIMIT, type CompletionClaim } from '../../../shared/verification-checklist'
import type { TracedTurn } from '../../trace-observation/chat-turn-trace'
import { isTestCommand, shellCommandOf } from '../agent-session-timeline/test-result-derivation'
import { runEnding } from './background-run-ending'
import { evidenceId } from './evidence-id'
import { endOf } from './finished-check-run'
import type { JournalRows } from './journal-at-turn-end'
import { userRequests, type RequestTurns } from './user-requests'

type CallRow = { itemId: string; body: AgentJournalToolCallItem }

export type ClaimedWork = Pick<CompletionClaim, 'id' | 'reported' | 'observed'> & {
  turn: TracedTurn
}

/** The tool an agent files a report with, and the part of its input that names checks. */
const REPORT_TOOL = 'present'
const reportSchema = z.object({
  data: z.object({
    checks: z.array(
      z.object({ id: z.string(), claim: z.enum(['passed', 'failed', 'not-run']).optional() })
    )
  })
})

/** The newest statement about each check, from reports that were really shown. */
function reportedChecks(calls: readonly CallRow[]): CompletionClaim['reported'] {
  const said = new Map<string, CompletionClaim['reported'][number]>()
  for (const { itemId, body } of calls) {
    if (body.name !== REPORT_TOOL || body.state !== 'completed') {
      continue
    }
    for (const { id, claim } of reportSchema.safeParse(body.input).data?.data.checks ?? []) {
      if (claim) {
        const item = recordedItemId(id)
        said.delete(item)
        said.set(item, { item, said: claim, evidence: evidenceId('report', itemId) })
      }
    }
  }
  return [...said.values()].slice(-CLAIM_LIST_LIMIT)
}

function outcomeOf(call: AgentJournalToolCallItem): CompletionClaim['observed'][number]['outcome'] {
  const ending = call.state === 'running' ? 'running' : runEnding(call, [])
  if (ending === 'running' || ending === 'untracked') {
    return 'unknown'
  }
  const { status } = endOf(ending, {})
  return status === 'passed' ? 'succeeded' : status === 'failed' ? 'failed' : 'unknown'
}

/** Test commands that are a run of no listed check. */
function otherTestRuns(
  calls: readonly CallRow[],
  checkRuns: ReadonlySet<string>
): CompletionClaim['observed'] {
  return calls
    .filter(({ itemId, body }) => {
      const command = shellCommandOf(body)
      return command !== null && isTestCommand(command) && !checkRuns.has(itemId)
    })
    .slice(-CLAIM_LIST_LIMIT)
    .map(({ itemId, body }) => ({ evidence: evidenceId('run', itemId), outcome: outcomeOf(body) }))
}

function callsOf(journal: JournalRows): Map<string, CallRow[]> {
  const calls = new Map<string, CallRow[]>()
  journal.visitItemsWithLinkage((itemId, _sequence, body, attribution) => {
    const scope = attribution.turnScope
    if (
      body.kind === 'tool-call' &&
      scope?.kind === 'turn' &&
      isRootAgentJournalItem(attribution)
    ) {
      const own = calls.get(scope.turnItemId)
      if (own) {
        own.push({ itemId, body })
      } else {
        calls.set(scope.turnItemId, [{ itemId, body }])
      }
    }
  })
  return calls
}

function callsIn({ turns }: RequestTurns, calls: ReadonlyMap<string, CallRow[]>): CallRow[] {
  return turns.flatMap(({ itemId }) => calls.get(itemId) ?? [])
}

/** What the running request's agent has reported so far. */
export function reportedSoFar(
  journal: JournalRows,
  correctionIds: readonly string[]
): CompletionClaim['reported'] {
  const request = userRequests(journal, correctionIds).at(-1)
  return request ? reportedChecks(callsIn(request, callsOf(journal))) : []
}

/** The newest finished work. Null while the agent works, and when that work was cut off or failed,
 *  because nobody claimed then that it is done. An answer without any call claims nothing new. */
export function claimedWork(
  journal: JournalRows,
  correctionIds: readonly string[],
  checkRuns: ReadonlySet<string>
): ClaimedWork | null {
  const requests = userRequests(journal, correctionIds)
  if (requests.at(-1)?.turns.at(-1)?.turn.state === 'running') {
    return null
  }
  const calls = callsOf(journal)
  const worked = requests.findLast((request) => callsIn(request, calls).length > 0)
  const last = worked?.turns.at(-1)
  if (
    !worked ||
    !last ||
    last.turn.state !== 'completed' ||
    readAgentJournalTurnOutcome(last.turn) !== 'success'
  ) {
    return null
  }
  const own = callsIn(worked, calls)
  return {
    id: evidenceId('turn', last.itemId),
    // Of these two the send comes first, and an earlier time only finds events of other turns too.
    turn: {
      turnId: last.turn.turnId,
      journalItemId: last.itemId,
      since: last.turn.requestedAt ?? last.turn.startedAt ?? 0
    },
    reported: reportedChecks(own),
    observed: otherTestRuns(own, checkRuns)
  }
}
