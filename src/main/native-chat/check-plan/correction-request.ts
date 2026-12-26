// Which message of the person a chat is working on, and what the agent is asked when one
// correction is started for it.

import type { AgentJournalTurnLifecycle } from '../../../shared/agent-session-journal-types'
import {
  VERIFICATION_STATUS_WORDS,
  type CompletionClaim,
  type CompletionWarning,
  type VerificationItem
} from '../../../shared/verification-checklist'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'
import type { StoredCheck } from './check-plan-records'
import { FILES_PLACEHOLDER } from './check-policy'
import type { StandingFailure } from './check-verdicts'
import { failureExcerpt } from './failure-excerpt'
import { userRequests } from './user-requests'

export type UserRequest = {
  id: string
  /** Nothing was asked in this chat before it. */
  isFirst: boolean
  askedAt: number
  /** Since when every model call belongs to it. The agent can answer before its turn's start is
   *  recorded, so that start would leave its first calls out. */
  callsSince: number
  /** The chat's newest turn, which may be one the agent opened while still on this request. */
  turn: AgentJournalTurnLifecycle
  workedMs: number
}

/** The newest message a person sent that opened a turn. */
export function latestUserRequest(
  journal: Pick<TurnObserverJournal, 'visitItemsWithLinkage' | 'itemBody'>,
  operationIds: readonly string[],
  now: number
): UserRequest | null {
  const requests = userRequests(journal, operationIds)
  const asked = requests.at(-1)
  const own = (asked?.turns ?? []).map(({ turn }) => turn)
  const [first] = own
  const turn = own.at(-1)
  if (!asked || !first || !turn) {
    return null
  }
  const askedAt = first.requestedAt ?? first.startedAt ?? now
  return {
    id: asked.id,
    isFirst: requests.length === 1,
    askedAt,
    // A call that ended in the very millisecond the turn before did was that turn's last.
    callsSince: Math.max(askedAt, (asked.before?.completedAt ?? 0) + 1),
    turn,
    workedMs: own.reduce(
      (total, { startedAt = now, completedAt = now }) =>
        total + Math.max(0, completedAt - startedAt),
      0
    )
  }
}

/** What else is open, for a correction to know and not to act on. */
export type OpenEvidence = Pick<CompletionClaim, 'reported' | 'warnings'> & {
  items: readonly VerificationItem[]
}

const FAILURES_SHOWN = 3
const OPEN_SHOWN = 5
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

/** One failure as the host saw it: the part of the output that says why, and what would pass. */
export function failureText(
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

function openLine(
  { item, kind, reported, observed, verified }: CompletionWarning,
  { items, reported: reports }: OpenEvidence
): string {
  const about = items.find(({ id }) => id === item)
  const said = reports.find((report) => report.item === item)?.said
  const evidence = [...reported, ...observed, ...verified].join(', ')
  return [
    `- ${about?.title ?? item}: ${about ? VERIFICATION_STATUS_WORDS[about.status] : kind}`,
    ...(said ? [`you reported it as ${said}`] : []),
    ...(evidence ? [evidence] : [])
  ].join('; ')
}

/** A failure is only worth repeating here when the agent reported something about it. */
function openText(open: OpenEvidence): string[] {
  const lines = open.warnings
    .filter(({ verified, reported }) => verified.length === 0 || reported.length > 0)
    .slice(0, OPEN_SHOWN)
    .map((warning) => openLine(warning, open))
  return lines.length > 0
    ? [`For your information only, these have no current pass:\n${lines.join('\n')}`]
    : []
}

/** What the agent is asked, from the recorded failures alone. */
export function correctionRequestText(
  failures: readonly StandingFailure<StoredCheck>[],
  outputOf: (recordId: string) => string | undefined,
  directory: string | null,
  open: OpenEvidence
): string {
  const rest = failures.length - FAILURES_SHOWN
  return [
    'Quirky read the checks this change needs, and these failed. You get one automatic correction for this request.',
    ...failures
      .slice(0, FAILURES_SHOWN)
      .map((failure) => failureText(failure, outputOf, directory)),
    ...(rest > 0 ? [`${rest} more failed.`] : []),
    ...openText(open),
    'Fix the cause, then run the failed checks once more on the final files. Don’t change what a check covers. If you can’t fix it, say what still fails.'
  ].join('\n\n')
}
