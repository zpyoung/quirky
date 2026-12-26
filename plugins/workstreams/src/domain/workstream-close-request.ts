import { sha256Hex } from '../store/workstreams-db'
import type {
  ClosePreviewMemberAssessment,
  RequestedCheckout,
  WorkstreamDecision,
  WorkstreamDecisionOption
} from './workstream-types'

/** How long an approval may wait to run, and how long "keep it open" stands. */
export const CLOSE_ANSWER_STANDS_MS = 24 * 60 * 60 * 1000

const CLOSE = 'close'
const QUESTION_MAX = 2000

/** The host records `desktop` and `phone` only for a person; a paired computer is another actor. */
export function isCloseApproval(optionId: string | null | undefined, actor: string): boolean {
  return optionId === CLOSE && (actor === 'desktop' || actor === 'phone')
}

export type CloseRequestState = {
  status:
    | 'waiting_for_owner'
    | 'approved'
    | 'declined'
    | 'closed'
    | 'partly_closed'
    | 'not_closed'
    | 'withdrawn'
  reason: string | null
}

/** Where a close request stands; null for every other decision. */
export function closeRequestState(decision: WorkstreamDecision): CloseRequestState | null {
  if (!decision.closeRequest) {
    return null
  }
  if (decision.state !== 'settled') {
    return { status: 'waiting_for_owner', reason: null }
  }
  const { run } = decision.closeRequest
  if (run) {
    return { status: run.state, reason: run.reason }
  }
  if (decision.answeredBy === 'system') {
    return { status: 'withdrawn', reason: decision.answerText }
  }
  // an older release settles this like any other question, and closes nothing
  return decision.answerOptionId === CLOSE
    ? { status: 'not_closed', reason: "The approval couldn't be confirmed. Ask again." }
    : { status: 'declined', reason: decision.answerText }
}

/** What the members and their commits are now, to tell whether a request is still the same one. */
export function closeEvidence(epoch: number, members: ClosePreviewMemberAssessment[]): string {
  return sha256Hex(
    JSON.stringify([
      epoch,
      ...members.map((member) => [member.memberKey, member.headOid, member.branch])
    ])
  )
}

export function closeRequestDigest(evidence: string, removeMemberKeys: string[]): string {
  return sha256Hex(JSON.stringify([evidence, ...removeMemberKeys.toSorted()]))
}

/** One line, so a name can't pass for another line of the question. */
function quoted(name: string, max: number): string {
  const line = name
    .replace(/[\p{C}\p{Z}]+/gu, ' ')
    .replaceAll('"', "'")
    .trim()
  return `"${line.length > max ? `${line.slice(0, max - 1)}…` : line}"`
}

function pushState(unpushedCommits: number | null): string {
  if (unpushedCommits === null) {
    return "Quirky can't tell whether its commits are pushed."
  }
  if (unpushedCommits === 0) {
    return 'all commits are pushed.'
  }
  return unpushedCommits === 1
    ? "1 commit isn't pushed."
    : `${unpushedCommits} commits aren't pushed.`
}

/** The question for the owner, or null when it can't name every checkout in full. */
export function closeQuestion(name: string, checkouts: RequestedCheckout[]): string | null {
  const count = checkouts.length === 1 ? '1 checkout' : `${checkouts.length} checkouts`
  const question = [
    `Close workstream ${quoted(name, 80)}${checkouts.length > 0 ? ` and delete ${count}` : ''}?`,
    "An agent on a paired device asked for this. Closing stops the workstream's agents and archives it.",
    '',
    ...(checkouts.length > 0
      ? [
          'These checkouts would be deleted, and any terminal or chat still open in them is closed:',
          ...checkouts.map(({ label, branch, headOid, unpushedCommits }) => {
            const on = branch ? `branch ${quoted(branch, 60)}` : 'no branch'
            return `- ${quoted(label, 60)} (${on}, commit ${headOid.slice(0, 7)}): ${pushState(unpushedCommits)}`
          })
        ]
      : ['No checkouts would be deleted.']),
    '',
    'If the members or these checkouts change before this runs, nothing is closed.'
  ].join('\n')
  return question.length > QUESTION_MAX ? null : question
}

export function closeOptions(checkouts: RequestedCheckout[]): WorkstreamDecisionOption[] {
  const { length } = checkouts
  const label =
    length === 0
      ? 'Close workstream'
      : `Close and delete ${length === 1 ? '1 checkout' : `${length} checkouts`}`
  return [
    { id: CLOSE, label },
    { id: 'keep', label: 'Keep it open' }
  ]
}
