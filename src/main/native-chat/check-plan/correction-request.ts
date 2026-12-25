// Which message of the person a chat is working on, and what the agent is asked when one
// correction is started for it.

import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentJournalTurnLifecycle } from '../../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'
import type { StoredCheck } from './check-plan-records'
import { FILES_PLACEHOLDER } from './check-policy'
import type { StandingFailure } from './check-verdicts'
import { failureExcerpt } from './failure-excerpt'

export type UserRequest = {
  id: string
  askedAt: number
  /** Since when every model call belongs to it. The agent can answer before its turn's start is
   *  recorded, so that start would leave its first calls out. */
  callsSince: number
  /** The chat's newest turn, which may be one the agent opened while still on this request. */
  turn: AgentJournalTurnLifecycle
  workedMs: number
}

/** The newest message a person sent that opened a turn. One of `operationIds` carries a correction,
 *  and a turn the agent opened itself carries nothing new, so both belong to the request before. */
export function latestUserRequest(
  journal: Pick<TurnObserverJournal, 'visitItemsWithLinkage'>,
  operationIds: readonly string[],
  now: number
): UserRequest | null {
  const corrections = new Set(operationIds.map(agentJournalSubmissionKey))
  const turns: AgentJournalTurnLifecycle[] = []
  journal.visitItemsWithLinkage((_itemId, _sequence, body, attribution) => {
    const turn = isRootAgentJournalItem(attribution) ? readAgentJournalTurn(body) : null
    if (turn) {
      turns.push(turn)
    }
  })
  const asked = turns.findLastIndex(
    ({ startedBy, userItemId }) =>
      startedBy !== 'agent' && userItemId !== undefined && !corrections.has(userItemId)
  )
  const own = turns.slice(Math.max(0, asked))
  const before = turns[asked - 1]
  const [first] = own
  const turn = own.at(-1)
  if (asked === -1 || first?.userItemId === undefined || !turn) {
    return null
  }
  const askedAt = first.requestedAt ?? first.startedAt ?? now
  return {
    id: first.userItemId,
    askedAt,
    // A call that ended in the very millisecond the turn before did was that turn's last.
    callsSince: Math.max(askedAt, (before?.completedAt ?? 0) + 1),
    turn,
    workedMs: own.reduce(
      (total, { startedAt = now, completedAt = now }) =>
        total + Math.max(0, completedAt - startedAt),
      0
    )
  }
}

const FAILURES_SHOWN = 3
const FILES_SHOWN = 5
const COMMAND_CHARS = 500

function quoted(text: string): string {
  return text
    .split('\n')
    .map((line) => `  > ${line}`)
    .join('\n')
}

function expectedOutcome({ check, files }: StandingFailure): string {
  if (check.run === undefined) {
    return `CI’s “${check.title}” passes. Quirky reads that later, so don’t wait for it.`
  }
  const command = check.run.replace(FILES_PLACEHOLDER, () => files.join(' '))
  return `\`${command.length <= COMMAND_CHARS ? command : check.run}\` exits with code 0 on the final files.`
}

function failureText(
  failure: StandingFailure<StoredCheck>,
  outputOf: (recordId: string) => string | undefined,
  directory: string | null
): string {
  const { check, files, recorded } = failure
  const excerpt = failureExcerpt(outputOf(recorded.id) ?? '', directory)
  const location = excerpt?.location ?? files.slice(0, FILES_SHOWN).join(', ')
  const evidence = recorded.result.evidence[0]?.id
  const link = evidence && recorded.urls[evidence]
  return [
    check.title,
    ...(excerpt
      ? [`- Failure:\n${quoted(excerpt.text)}`]
      : ['- Failure: it failed and Quirky has no output of it.']),
    ...(location ? [`- Location: ${location}`] : []),
    `- Expected: ${expectedOutcome(failure)}`,
    ...(evidence ? [`- Evidence: ${link ?? `${evidence}, a run in this chat`}`] : [])
  ].join('\n')
}

/** What the agent is asked, from the recorded failures alone. */
export function correctionRequestText(
  failures: readonly StandingFailure<StoredCheck>[],
  outputOf: (recordId: string) => string | undefined,
  directory: string | null
): string {
  const rest = failures.length - FAILURES_SHOWN
  return [
    'Quirky read the checks this change needs, and these failed. You get one automatic correction for this request.',
    ...failures
      .slice(0, FAILURES_SHOWN)
      .map((failure) => failureText(failure, outputOf, directory)),
    ...(rest > 0 ? [`${rest} more failed.`] : []),
    'Fix the cause, then run the failed checks once more on the final files. Don’t change what a check covers. If you can’t fix it, say what still fails.'
  ].join('\n\n')
}
