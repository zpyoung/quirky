import type { RaceState, RaceWorkerState } from './loop-race'

/** Files arrived once already; a repeat of them changes nothing. */
const HAS_SUBMITTED: ReadonlySet<RaceWorkerState> = new Set([
  'submitted',
  'checked',
  'duplicate',
  'unchanged',
  'unverified'
])

/**
 * Whether a worker's files may still join its race. `late` keeps the cost and time but never the
 * files: a race that moved on has compared a set that nothing may change.
 */
export function submissionOf(
  race: { state: RaceState; wave: number },
  worker: { state: RaceWorkerState; wave: number }
): 'accepted' | 'repeated' | 'late' {
  if (HAS_SUBMITTED.has(worker.state)) {
    return 'repeated'
  }
  return race.state === 'running' && worker.wave === race.wave && worker.state === 'stopped'
    ? 'accepted'
    : 'late'
}

/** Whether a measurement of a worker's files still counts, so none can change a frozen set. */
export function countsMeasurement(
  race: { state: RaceState },
  worker: { state: RaceWorkerState }
): boolean {
  return race.state === 'checking' && worker.state === 'submitted'
}

export type RaceSubmission = {
  lane: number
  /** The same text for the same files and named outputs. */
  contents: string
}
export type RaceDistinctness =
  | { kind: 'distinct' }
  | { kind: 'unchanged' }
  | { kind: 'duplicate'; of: number }

/**
 * Sorts submissions by content before any is checked, so a copy costs no check. The lowest lane
 * is the original, whichever worker finished first.
 */
export function distinctResults(
  startContents: string,
  submissions: readonly RaceSubmission[]
): Map<number, RaceDistinctness> {
  const originals = new Map<string, number>()
  const results = new Map<number, RaceDistinctness>()
  for (const { lane, contents } of [...submissions].sort((a, b) => a.lane - b.lane)) {
    const original = originals.get(contents)
    if (contents === startContents) {
      results.set(lane, { kind: 'unchanged' })
    } else if (original === undefined) {
      originals.set(contents, lane)
      results.set(lane, { kind: 'distinct' })
    } else {
      results.set(lane, { kind: 'duplicate', of: original })
    }
  }
  return results
}

/**
 * The checkpoint the next wave starts from. Only a checked result that may be used replaces the one
 * before it, so an unverified, failing or copied result is never built on.
 */
export function nextWaveParent(
  current: number,
  picked: number | null,
  results: readonly { candidate: number; selectable: boolean }[]
): number {
  const isVerified = results.some(({ candidate, selectable }) => candidate === picked && selectable)
  return picked !== null && isVerified ? picked : current
}
