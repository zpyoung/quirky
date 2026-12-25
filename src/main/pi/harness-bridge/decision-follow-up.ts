// A person's answer to a report, checked when it reaches the agent. The rows they chose from are the
// ones Quirky stored when it asked, never what a message, a tool or a view says they were.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  decisionDescriptor,
  PRESENT_ANSWER_LENGTH
} from '../../../shared/harness-bridge/harness-module-contracts'
import {
  CHOICE_FIELD,
  chosenIds,
  NOTE_FIELD
} from '../../../shared/harness-bridge/report-templates/decision-form'
import { isPlainObject } from '../../../shared/view-spec/view-spec-check-state'
import type { ReportAnswer } from '../../native-chat/agent-session-wire/structured-agent-session-report-answers'

export const proposalSchema = z.object({
  viewId: z.string(),
  template: z.string(),
  title: z.string(),
  decision: decisionDescriptor,
  /** The `reportDigest` of what the chat was given to show. */
  report: z.string(),
  /** The workspace's exact files when it was shown; null when they couldn't be read. */
  files: z.string().nullable()
})
export type Proposal = z.infer<typeof proposalSchema>

export type AnsweredProposal = {
  proposal: Proposal
  answer: ReportAnswer
  /** The same report was asked about again after it. */
  newerReport: boolean
  /** The agent went on before Quirky could check it, so the files no longer say anything about it. */
  tooLate: boolean
}

/** `value` with every list in one order, but for the words of a row, whose place says what they mean. */
function inAnyOrder(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.every((each) => typeof each === 'string')
      ? value
      : value.map((each) => JSON.stringify(inAnyOrder(each))).sort()
  }
  return isPlainObject(value)
    ? Object.keys(value)
        .sort()
        .map((key) => [key, JSON.stringify(inAnyOrder(value[key]))])
    : value
}

/** The same for two reports only when they ask and say the same, in whatever order. */
export const reportDigest = (spec: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(inAnyOrder(spec)) ?? '')
    .digest('hex')

/** Where `answer` stands in `message` as a whole; -1 when it doesn't. A message that was too long to
 *  look up ends inside its answer. */
function wholeAnswerAt(message: string, answer: string): number {
  for (let at = message.indexOf(answer); at !== -1; at = message.indexOf(answer, at + 1)) {
    const after = message.slice(at + answer.length)
    if ((at === 0 || message[at - 1] === '\n') && (after === '' || after.startsWith('\n\n'))) {
      return at
    }
  }
  const [heading = answer] = answer.split('\n', 1)
  const last = message.lastIndexOf(heading)
  const cutOff = message.length === PRESENT_ANSWER_LENGTH && last !== -1
  return cutOff && answer.startsWith(message.slice(last)) ? last : -1
}

/** The answers a message carries, in its own order. `answered` is newest first, so of two reports
 *  that were answered in the same words the message means the newer one. */
export function answersIn(
  message: string,
  answered: readonly AnsweredProposal[]
): AnsweredProposal[] {
  const found: { at: number; end: number; each: AnsweredProposal }[] = []
  // The longest first: the start of one answer can be all of another.
  const longestFirst = [...answered].sort((a, b) => b.answer.text.length - a.answer.text.length)
  for (const each of longestFirst) {
    const { text } = each.answer
    const at = wholeAnswerAt(message, text)
    if (at !== -1 && !found.some((other) => at < other.end && other.at < at + text.length)) {
      found.push({ at, end: at + text.length, each })
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ each }) => each)
}

/** What has to be settled with the person before anything is done about their choice. */
function openQuestions(
  { proposal, answer, newerReport, tooLate }: AnsweredProposal,
  chosen: ReadonlySet<string>,
  files: string | null
): string[] {
  const missing = proposal.decision.options.flatMap(({ id, needs }) => {
    const without = chosen.has(id) ? needs.filter((need) => !chosen.has(need)) : []
    return without.length > 0
      ? [`${id} needs ${without.join(', ')}, which they did not choose.`]
      : []
  })
  return [
    ...missing,
    ...(answer.superseded
      ? ['Another agent asked this, or the chat was cleared since, so the report may not apply.']
      : []),
    // An agent may change its own view, and this is what the person read when they chose.
    ...(reportDigest(answer.report) !== proposal.report
      ? [
          'The report was changed after Quirky first showed it, so the question or its rows may mean something else.'
        ]
      : []),
    ...(newerReport ? ['A newer version of this report was shown after it.'] : []),
    ...(tooLate
      ? ['Work went on after this answer before Quirky could check it.']
      : proposal.files === null || files === null
        ? ['Quirky couldn’t tell whether files changed since the report was shown.']
        : proposal.files === files
          ? []
          : ['Files in the workspace changed since the report was shown.'])
  ]
}

const listed = (ids: readonly string[]): string => (ids.length > 0 ? ids.join(', ') : '(no item)')

/** What the agent is told beside the person's own words. It narrows the answer and adds nothing. */
export function followUpText(answered: AnsweredProposal, files: string | null): string {
  const { proposal, answer } = answered
  const { viewId, template, title, decision } = proposal
  const { fields, viewVersion } = answer.reply
  const chosen = new Set(chosenIds(fields.find(({ id }) => id === CHOICE_FIELD)?.value))
  const note = fields.some(({ id }) => id === NOTE_FIELD)
  const ids = decision.options.map(({ id }) => id)
  const problems = openQuestions(answered, chosen, files)
  return [
    `Quirky’s record of the answer above, for the report "${title}" (${template}, view ${viewId}, version ${viewVersion}, revision ${decision.revision ?? 'not given'}):`,
    `- Chosen: ${listed(ids.filter((id) => chosen.has(id)))}`,
    `- Not chosen: ${listed(ids.filter((id) => !chosen.has(id)))}`,
    ...(decision.omitted > 0
      ? [`- Not shown to them, so not covered: ${decision.omitted} more`]
      : []),
    ...(problems.length > 0
      ? [
          'Change nothing yet. First ask the user once, in ordinary text, how to go on, because:',
          ...problems.map((problem) => `- ${problem}`)
        ]
      : chosen.size > 0
        ? ['Do only what they chose, as one piece of work.']
        : ['Do none of the items.']),
    ...(note || answer.wroteSince
      ? [
          'What the user wrote in their own words counts too. If it conflicts with this choice, ask which one they mean.'
        ]
      : []),
    'This choice passes no check and answers no permission request. Tools here run with full access and Quirky does not hold them to it, so leave everything they did not choose alone.'
  ].join('\n')
}
