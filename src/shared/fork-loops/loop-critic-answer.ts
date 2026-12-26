import { z } from 'zod'
import { redactLoopAttemptText } from './loop-attempt'
import type { LoopFinding } from './loop-finding'
import { rubricQuoteIsReal, type RubricArtifact } from './rubric-assessment'

const CLAIM_CHARS = 500
const QUOTE_CHARS = 200
/** Any left out are raised again by the next review, because their quotes are still there. */
const OBJECTIONS_PER_REVIEW = 20

const CriticAnswerSchema = z.object({
  objections: z.array(
    z.object({
      claim: z.string(),
      requirement: z.string(),
      artifact: z.string(),
      quote: z.string()
    })
  ),
  earlier: z
    .array(
      z.object({
        finding: z.string(),
        state: z.enum(['fixed', 'open']),
        artifact: z.string().nullish(),
        quote: z.string().nullish()
      })
    )
    .default([])
})
type CriticAnswer = z.infer<typeof CriticAnswerSchema>
type Citation = { artifact: string; quote: string }

/** An objection whose quote is nowhere in its artifact. It is shown, and holds nothing back. */
export type UnsupportedObjection = { claim: string; artifact: string }

export type CriticReviewSubject = Pick<LoopFinding, 'scope' | 'objectiveRevision' | 'raised'>

/** `raised` and `closed` are findings to store; `open` names every one the work still has. */
export type CriticReading =
  | {
      result: 'unknown'
      reason: 'unusable-answer' | 'only-unsupported'
      unsupported: UnsupportedObjection[]
    }
  | {
      result: 'clear' | 'objected'
      raised: LoopFinding[]
      closed: LoopFinding[]
      open: string[]
      unsupported: UnsupportedObjection[]
    }

function keptQuote(quote: string): string {
  return quote.replace(/\s+/g, ' ').trim().slice(0, QUOTE_CHARS).trim()
}

function isReal({ artifact, quote }: Citation, artifacts: readonly RubricArtifact[]): boolean {
  const text = artifacts.find(({ id }) => id === artifact)?.text
  return text != null && rubricQuoteIsReal(quote, text)
}

function citesSame(left: Citation, right: Citation): boolean {
  return left.artifact === right.artifact && keptQuote(left.quote) === keptQuote(right.quote)
}

/**
 * Whether the critic's word that a finding is fixed counts: what it read has changed since, and the
 * quoted defect is gone or other text really there shows the fix.
 */
function isShownFixed(
  finding: LoopFinding,
  answer: CriticAnswer,
  subject: string,
  artifacts: readonly RubricArtifact[]
): boolean {
  const answers = answer.earlier.filter((entry) => entry.finding === finding.id)
  if (
    finding.raised.subject === subject ||
    answers.length === 0 ||
    answers.some(({ state }) => state === 'open')
  ) {
    return false
  }
  const wasRead = artifacts.some(({ id, text }) => id === finding.artifact && text !== null)
  return (
    (wasRead && !isReal(finding, artifacts)) ||
    answers.some(({ artifact, quote }) => {
      const shown = { artifact: artifact ?? '', quote: quote ?? '' }
      return isReal(shown, artifacts) && !citesSame(shown, finding)
    })
  )
}

/**
 * Turns a critic's raw answer into findings. Its word alone settles nothing: an objection needs a
 * quote that is really in what it read, and "clear" needs every earlier finding shown to be fixed.
 * `findings` are those of the same scope and goal, closed ones included.
 */
export function readCriticAnswer(input: {
  /** Null when there was no usable line. Untyped because a model wrote it. */
  answer: unknown
  artifacts: readonly RubricArtifact[]
  findings: readonly LoopFinding[]
  subject: CriticReviewSubject
  now: number
}): CriticReading {
  const { artifacts, findings, subject, now } = input
  const { review } = subject.raised
  const parsed = CriticAnswerSchema.safeParse(input.answer)
  if (!parsed.success) {
    return { result: 'unknown', reason: 'unusable-answer', unsupported: [] }
  }
  const objections = parsed.data.objections.map((objection) => ({
    ...objection,
    // read whole, so an invented end can't hide behind a real start
    isSupported: isReal(objection, artifacts),
    quote: keptQuote(objection.quote),
    claim: redactLoopAttemptText(objection.claim, CLAIM_CHARS) ?? 'No description given.'
  }))
  const unsupported = objections
    .filter(({ isSupported }) => !isSupported)
    .slice(0, OBJECTIONS_PER_REVIEW)
    .map(({ claim, artifact }) => ({
      claim,
      artifact: redactLoopAttemptText(artifact) ?? ''
    }))
  const dismissed = findings.filter(({ state }) => state === 'dismissed')
  const standing = objections.filter(
    (objection) =>
      objection.isSupported && !dismissed.some((finding) => citesSame(finding, objection))
  )
  if (standing.length === 0 && unsupported.length > 0) {
    return { result: 'unknown', reason: 'only-unsupported', unsupported }
  }
  const earlier = findings.filter(({ state }) => state === 'open')
  const isFixed = (finding: LoopFinding): boolean =>
    !standing.some((objection) => citesSame(finding, objection)) &&
    isShownFixed(finding, parsed.data, subject.raised.subject, artifacts)
  const closed = earlier.filter(isFixed).map((finding): LoopFinding => ({
    ...finding,
    state: 'fixed',
    closed: { by: { review }, at: now }
  }))
  const raised = standing
    .filter(
      (objection, index) =>
        !earlier.some((finding) => citesSame(finding, objection)) &&
        standing.findIndex((other) => citesSame(other, objection)) === index
    )
    .slice(0, OBJECTIONS_PER_REVIEW)
    .map(({ claim, requirement, artifact, quote }, index): LoopFinding => ({
      ...subject,
      id: `r${review}-${index + 1}`,
      claim,
      requirement: redactLoopAttemptText(requirement, CLAIM_CHARS) ?? '',
      artifact,
      quote,
      state: 'open',
      closed: null
    }))
  const stillOpen = earlier.filter(({ id }) => !closed.some((finding) => finding.id === id))
  const open = [...stillOpen, ...raised].map(({ id }) => id)
  return { result: open.length > 0 ? 'objected' : 'clear', raised, closed, open, unsupported }
}
