import { LoopStoreError } from './loop-database'

/** Refuses a request made against an older state of the loop than the one it has now. */
export function assertExpectedRevision(current: number, expected: number | undefined): void {
  if (expected !== undefined && expected !== current) {
    throw new LoopStoreError(
      'loop_changed',
      'The loop changed since you looked at it. Check it, then try again.'
    )
  }
}
