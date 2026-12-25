import type { CheckApplicability } from '@quirky/plugin-sdk/check-results'
import { z } from 'zod'
import type {
  FailureCitation,
  FailureRetry,
  FailureResult,
  FaultKind
} from '../failure/failure-contract'
import { failureInput } from '../failure/failure-contract'
import { relativePath } from '../refresh/index-view'

/** Raise the number when the same index would give other proposals or IDs. */
export const PROPOSER = 'failure-checks@2'

const { index, start, target, fault, requireCurrent, depth } = failureInput.shape

/** The question a failure view already asked. */
export const failurePlace = { start, target, fault, depth }

export const checkInput = z.strictObject({
  index,
  ...failurePlace,
  requireCurrent,
  /** What an engine recorded for tests of this code. They are compared with the index, not trusted. */
  results: z
    .array(
      z.strictObject({
        test: z.strictObject({ path: relativePath, symbol: z.string().max(1024).optional() }),
        /** A CheckResult of `@quirky/plugin-sdk/check-results`, as it was received. */
        result: z.record(z.string(), z.json())
      })
    )
    .max(20)
    .default([])
})
export type CheckInput = z.output<typeof checkInput>

export type CheckKind =
  | 'single_launch'
  | 'persistent_failure'
  | 'timer_cleanup'
  | 'state_preserved'
  | 'later_success'
  | 'failure_contained'

/** One sentence of a check. The code says which one, and the rest fills it in. */
export type Statement = {
  code:
    | InitialCode
    | ExpectedCode
    | ForbiddenCode
    | 'stub_only'
    | 'clear_timers'
    | 'restore_state'
    | 'close_request'
  /** Names from the source. */
  names?: string[]
  /** Names there was no room for. */
  more?: number
  value?: number
  label?: string
}
type InitialCode =
  | 'calls'
  | 'condition'
  | 'effects_done'
  | 'done_unanswered'
  | 'may_be_done'
  | 'always_fails'
  | 'fails_then_succeeds'
type ExpectedCode =
  | 'one_launch'
  | 'reconcile_first'
  | 'same_key'
  | 'attempts_end'
  | 'attempts_once'
  | 'attempts_per_member'
  | 'attempts_decided'
  | 'delay_capped'
  | 'fallback_runs'
  | 'reaches_caller'
  | 'one_timer'
  | 'state_kept'
  | 'consent_kept'
  | 'answer_used'
  | 'steps_resume'
  | 'pauses_reset'
type ForbiddenCode =
  | 'second_launch'
  | 'stopped_runs'
  | 'asks_again'
  | 'timer_left'
  | 'attempts_overlap'
  | 'error_left'

/** A check someone could write. It names no command, because nothing here may run one. */
export type ProposedCheck = {
  /** The same for the same failure of the same code, in every index and after every reload. */
  id: string
  kind: CheckKind
  fault: {
    kind: FaultKind
    name: string
    path: string
    symbol: string | null
    citation: FailureCitation
  }
  initial: Statement[]
  expect: Statement[]
  forbid: Statement[]
  retry:
    | (Pick<FailureRetry, 'form' | 'repeats' | 'attempts' | 'delay'> & {
        citations: FailureCitation[]
      })
    | null
  cleanup: Statement[]
  citations: FailureCitation[]
  /** Read from the source, which can be wrong. Nobody has approved what should happen. */
  basis: 'hypothesis'
}

export type RelatedTest = { path: string; symbol: string | null }

export type AssessedResult = {
  test: RelatedTest
  checkId: string | null
  /** What `assessCheckResult` says of it beside this index. */
  applicability: CheckApplicability['applicability']
  reasons: string[]
  /** Whoever asked said that it belongs to this test. */
  link: 'declared'
}

export type RecordedRun = {
  approvalId: string
  run: string
  /** Whether it recorded the build this index was made from. */
  build: 'same' | 'another' | 'not_proven'
}

export type CheckCoverage = {
  /**
   * `uncovered`: no test in the index leads to this code. `related_tests`: some do, and nothing says
   * that they cover the failure. `unknown`: the search was cut short.
   */
  state: 'uncovered' | 'related_tests' | 'unknown'
  tests: RelatedTest[]
  testsOmitted: number
  /**
   * What was recorded, a result before a run. `stale`: all of it is about another state of the code.
   * `recorded`: a run of this build, which passes no check. `unknown`: nothing ties it to this code.
   */
  evidence: 'applies' | 'not_passed' | 'recorded' | 'stale' | 'unknown' | 'none'
  results: AssessedResult[]
  /** Results for tests that don't lead to this code. */
  resultsUnrelated: number
  /** Approved recordings of this workspace. A recording passes no check. */
  runs: RecordedRun[]
  next: 'write_test' | 'look_for_test' | 'review_test' | 'run_again'
}

export type RelatedChange = {
  id: string
  kind: string
  path: string
  symbol: string | null
  /** Null when only the baseline has this code. */
  citation: Pick<FailureCitation, 'path' | 'range' | 'contentDigest'> | null
}

type Generation = NonNullable<FailureResult['generation']>

export type CheckAnswer = {
  status: FailureResult['status']
  reason?: string
  proposer: typeof PROPOSER
  generation?: Generation
  proposals: ProposedCheck[]
  omitted: number
  coverage: CheckCoverage | null
  /** What an indexed baseline of the same workspace had otherwise. Null when there is none. */
  changed: {
    baseline: Generation
    changes: RelatedChange[]
    omitted: number
    /** The comparison was cut short, so there can be more. */
    partial: boolean
  } | null
  limits: FailureResult['limits']
  /** Only its owner starts a check. */
  execution: 'owner_decides'
}
