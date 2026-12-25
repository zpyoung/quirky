import { z } from 'zod'
import { digestSchema } from '../content-digest'
import type { FlowResult } from '../flow/flow-contract'
import {
  obligationQuestion,
  traceInput,
  type CurrentPlace,
  type RunRule
} from '../mapping/mapping-contract'
import type { RunBinding } from '../observation/run-binding'
import type { Place } from '../observed-flow/match-contract'
import type {
  CitedChange,
  RequirementProof,
  Verification
} from '../verification/verification-contract'
import type { ComparableRun } from './comparable-runs'
import type { OnceDoubt, RepeatedCompletion, RetriedOperation } from './once-rule'
import type { JudgeDoubt, JudgedRun } from './run-judge'

/** Raise the number when the same run and the same rule can get another answer. */
export const DETECTOR = 'run-rules@1' as const

export const DRIFT_LIMITS = {
  scenarios: 16,
  findings: 10,
  /** Of one rule. */
  runs: 4,
  retries: 5,
  insufficient: 8,
  changes: 3,
  tests: 3,
  textLength: 4000
} as const

export const driftInput = z.strictObject({
  workspaceId: traceInput.shape.workspaceId,
  /** Another index of this workspace than the one of its saved files. */
  generationId: digestSchema.optional(),
  /** The version to compare with. Runs of it are held against the rules too. */
  before: z.strictObject({ generationId: digestSchema }).optional(),
  /** Leave it out for the only running objective of the workspace. */
  of: obligationQuestion.optional(),
  /** Answer only when the index still describes the workspace. */
  requireCurrent: z.boolean().default(false),
  /** Leaves out the verdicts and what changed. */
  runsOnly: z.boolean().default(false)
})
export type DriftInput = z.output<typeof driftInput>
export const driftCountsInput = z.strictObject({})

/** Why something isn't known. None of these says that the code does what was approved. */
export type DriftUnknown =
  | Exclude<JudgeDoubt['reason'], 'retried'>
  | 'no_run'
  | 'result_stale'
  | 'result_unavailable'
  | 'verification_unavailable'

/** The run a fact comes from. An answer that is kept has to ask whether it is still readable. */
type OfRun = { run: string } & Pick<ComparableRun, 'approvalId' | 'about'>

export type RunRow = Pick<RunBinding, 'source' | 'environment' | 'run' | 'build' | 'member'> &
  Pick<ComparableRun, 'approvalId' | 'about'> & {
    generationId: string | null
    /** `none_seen` is no pass. */
    result: JudgedRun['result']
  }

export type InsufficientEvidence = Partial<OfRun> &
  Omit<OnceDoubt, 'reason'> & { reason: DriftUnknown }

/** One rule of a scenario with everything that recorded runs say about it. */
export type ScenarioDrift = {
  requirementId: string
  scenarioId: string | null
  /** Null when the scenario is no longer approved. */
  title: string | null
  rule: {
    linkId: string
    mappingId: string
    expects: RunRule
    /** The linked function in the asked index. */
    place: Place | null
    /** A person confirmed the rule for other code under this name. */
    confirmedForEarlierCode: boolean
  }
  /** Null when nothing was compared. */
  changes: CitedChange[] | null
  changesOmitted: number
  /** IDs of findings. */
  counterexamples: string[]
  counterexamplesOmitted: number
  /** Whether no independent review looked at the requirement. Null when nobody could say. */
  missingCheck: boolean | null
  retries: (OfRun & RetriedOperation & { failedOmitted: number })[]
  retriesOmitted: number
  insufficient: InsufficientEvidence[]
  insufficientOmitted: number
  runs: RunRow[]
  runsOmitted: number
  proof: Pick<RequirementProof, 'verified' | 'contradicted' | 'coverage' | 'evidenceId'> | null
}

/** One operation that completed more than once in one run. It is no verdict. */
export type Counterexample = {
  /** Stays the same after another import, a new index or a review. */
  id: string
  kind: 'observed_counterexample'
  requirementId: string
  scenarioId: string
  expected: { title: string; outcome: string; mustNot: string[]; rule: RunRule }
  /** Null when nothing is known to have changed. Its `changes` are null when nothing was compared. */
  guard: { changes: CitedChange[] | null; confirmedForEarlierCode: boolean } | null
  observed: {
    run: RunRow
    /** A digest that stands for the ID the program chose. */
    operation: string
    place: Place
    completions: number
    spans: RepeatedCompletion['attempts']
    omitted: number
  }
  citations: (Pick<CurrentPlace, 'path' | 'range' | 'contentDigest'> & { generationId: string })[]
  coverage: Pick<NonNullable<JudgedRun['read']>, 'spans' | 'complete' | 'conflicts'> & {
    configuration: 'not_recorded'
  }
  reproduce: { tests: Place[]; text: string }
}

/** Over all rules, and only about runs of the asked index and `before`. Null for what wasn't read. */
type DriftCounts = {
  changed: number | null
  counterexamples: number | null
  missingChecks: number | null
  retries: number | null
  /** Rules that leave something open, such as one without a run of the asked index. */
  insufficient: number | null
}

export type DriftAnswer = {
  status: 'ok'
  detector: typeof DETECTOR
  objectiveId: string
  approvalRevision: number | null
  generation: NonNullable<FlowResult['generation']>
  /** `none`: the workspace has no run that may be read. `not_read`: no rule needs one. */
  observed: 'none' | 'runs' | 'unavailable' | 'not_read'
  rules: { total: number; scenariosWithout: number }
  scenarios: ScenarioDrift[]
  findings: Counterexample[]
  counts: DriftCounts
  verification: Pick<Verification, 'state' | 'asOfMs' | 'workspaceRead'> | null
  omitted: { scenarios: number; runs: number; findings: number }
  limits: string[]
  /** The whole answer in words. */
  text: string
  ownership: 'unavailable'
}

/**
 * How often recorded runs and independent reviews agree, one count for each rule. A review judges a
 * whole requirement, so it may have found something else than the runs show.
 */
export type DriftCountsAnswer =
  | {
      status: 'ok'
      detector: typeof DETECTOR
      asOfMs: number
      /** False when a rule can be missing. */
      complete: boolean
      /** All of them. What no other number covers was seen by neither. */
      rules: number
      true: number
      disputed: number
      missed: number
      unknown: number
    }
  | { status: 'unavailable'; reason: string }
