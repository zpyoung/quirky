import type { CheckApplicability } from './check-results.js'

/** Results and expectations are untyped: several cases are deliberately unreadable. */
export const CHECK_RESULT_FIXTURES: ({
  name: string
  result: Record<string, unknown>
  expected: Record<string, unknown>
} & CheckApplicability)[]
