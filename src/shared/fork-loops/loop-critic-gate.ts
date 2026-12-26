import type { LoopFinding } from './loop-finding'
import type { LoopCriticVerdict } from './loop-agent-gate'

/** Unknown reviews in a row before a person has to look; asking on would only cost money. */
const UNKNOWN_REVIEWS = 2

/** One stored review, as the gate needs it. */
export type LoopCriticReview = Pick<LoopFinding, 'scope' | 'objectiveRevision'> & {
  /** Its number in the loop, rising. */
  review: number
  /** The iteration whose work it read. */
  n: number
  /** The workspace state it read; null when the host couldn't tell. */
  input: string | null
  result: 'clear' | 'objected' | 'unknown'
  /** The findings it left open. */
  open: readonly string[]
  /** Why it is unknown. */
  reason: string | null
  /** An artifact was missing or too large, which asking again can't change. */
  isUnreadable: boolean
}

/**
 * What the critic's reviews say about the work as it is now. This is no acceptance: a decision asks
 * for it only once everything else accepts the work, and can only be held back by it.
 */
export function criticVerdict({
  reviews,
  findings,
  scope,
  objectiveRevision,
  currentInput,
  reviewedThrough,
  maxRounds
}: {
  reviews: readonly LoopCriticReview[]
  findings: readonly LoopFinding[]
  scope: string
  objectiveRevision: number
  currentInput: string | null
  /** The last review a person has resumed past, so the loop's own agent can't refill the rounds. */
  reviewedThrough: number
  maxRounds: number
}): LoopCriticVerdict {
  const isCurrent = (entry: Pick<LoopFinding, 'scope' | 'objectiveRevision'>): boolean =>
    entry.scope === scope && entry.objectiveRevision === objectiveRevision
  const ofScope = reviews
    .filter(isCurrent)
    .sort((left, right) => left.review - right.review)
    .map((entry): LoopCriticReview =>
      entry.input === null ? { ...entry, result: 'unknown' } : entry
    )
  const counted = ofScope.filter(({ review }) => review > reviewedThrough)
  const latest =
    currentInput === null ? undefined : ofScope.findLast(({ input }) => input === currentInput)
  if (!latest || latest.result === 'unknown') {
    const recent = counted.slice(-UNKNOWN_REVIEWS)
    const gaveUp =
      recent.length === UNKNOWN_REVIEWS && recent.every(({ result }) => result === 'unknown')
    const isUnreadable = latest?.isUnreadable === true && latest.review > reviewedThrough
    return gaveUp || isUnreadable
      ? { kind: 'unavailable', reason: (latest ?? recent.at(-1))?.reason ?? 'no usable answer' }
      : { kind: 'review' }
  }
  const known = findings.filter(isCurrent)
  const open = known.filter(({ state }) => state === 'open')
  const left = latest.open.map((id) => known.find((finding) => finding.id === id)?.state)
  if (left.includes('open')) {
    // the same work can be reviewed again after a pause, which gives nobody another try at it
    const rounds = new Set(counted.filter(({ result }) => result === 'objected').map(({ n }) => n))
    return { kind: rounds.size >= maxRounds ? 'rounds-used' : 'objected', open: open.length }
  }
  // the files went back to an earlier state, so a finding it left or one raised since needs a look
  return open.length > 0 || left.some((state) => state !== 'dismissed')
    ? { kind: 'review' }
    : { kind: 'clear' }
}
