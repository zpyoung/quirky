import type {
  OwnershipAnswer,
  OwnershipChangeAnswer,
  OwnershipMap,
  OwnershipMatch
} from './ownership.js'

/** A sample map with two sample exceptions. It describes no real checkout; never use it for a review. */
export const OWNERSHIP_FIXTURE_MAP: OwnershipMap

/** Inputs are untyped: several cases are deliberately unreadable. */
export const OWNERSHIP_FIXTURES: {
  name: string
  query: Record<string, unknown>
  context: { map: unknown; grant: unknown; snapshot: unknown }
  /** Every change and match the answer must hold, by the fields that decide a review. */
  expected:
    | { status: 'denied' }
    | Pick<Extract<OwnershipAnswer, { status: 'unavailable' }>, 'status' | 'reason'>
    | {
        status: 'answered'
        changes: (Pick<OwnershipChangeAnswer, 'id' | 'status'> & {
          matches: (Pick<OwnershipMatch, 'mechanism' | 'relation'> & Partial<OwnershipMatch>)[]
        })[]
      }
}[]
