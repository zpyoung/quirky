import { randomUUID } from 'node:crypto'
import type { ComparisonConstraint } from '../../packages/plugin-sdk/objective-comparison'
import {
  PERSON_NEEDED_PREFIX,
  type ObservationValue
} from '../../shared/fork-loops/adaptive-observation'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import { loopRubricFeedback } from '../../shared/fork-loops/loop-rubric-feedback'
import type { LoopRubricJudgmentView } from '../../shared/fork-loops/loop-rubric-judgment'
import {
  LOOP_JUDGE_SUPPORT,
  rubricAssessorBinary
} from '../../shared/fork-loops/loop-judge-support'
import { rubricSetupProblem } from '../../shared/fork-loops/loop-rubric-setup'
import type { RubricAssessment } from '../../shared/fork-loops/rubric-assessment'
import { UNMETERED_CALLS, type LoopCallMeter } from './loop-call-meter'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopRecordsDatabase } from './loop-database-write'
import type { LoopTargets } from './loop-driver-types'
import { createLocalEvaluatorCli, type LoopEvaluatorCli } from './loop-evaluator'
import {
  collectRubricArtifacts,
  rubricPromptText,
  type HostCheckReport
} from './loop-rubric-artifacts'
import { compareVersions, type LoopRubricComparisonArgs } from './loop-rubric-comparison'
import { judgmentDraft } from './loop-rubric-judgment-draft'
import { sampleRubric } from './loop-rubric-sampling'
import { LoopRubricStore, rubricBinding, type RubricMeasurementKey } from './loop-rubric-store'
import { checkReports, requirementsOf, treeOfInput } from './loop-rubric-subject'

/** What judging one version and comparing two have in common. */
export type LoopRubricMeasurementArgs = {
  loop: StoredLoop
  signalId: string
  rubric: LoopRubric
  objectiveRevision: number
  /** The queue item claim or the whole loop; see `LOOP_EVIDENCE_SCOPE`. */
  scope: string
  /** The last settled iteration of the scope. */
  iteration: StoredIteration
  /** Identity of the workspace being judged; null when the host could not establish one. */
  input: string | null
  targets: LoopTargets
  /** Every model call goes through this, or it isn't made. */
  meter: LoopCallMeter
  signal: AbortSignal
}

export type LoopRubricAssessmentArgs = LoopRubricMeasurementArgs & {
  /**
   * The hard constraints measured in this round. One that is absent is not passed: the decision
   * checks every constraint itself against the same workspace state.
   */
  constraints: ComparisonConstraint[]
  /** What the host's commands printed in this round. */
  checks: HostCheckReport[]
}

export type LoopRubricMeasurement = {
  /** `detail` and `reason` are codes: they reach the worker and the CLI. */
  value: Exclude<ObservationValue, { kind: 'reading' }>
  /** What the worker may read about the judgment, already bounded. */
  feedback: string | null
  judgmentId: string | null
}

export type LoopRubricAssessor = {
  assess(args: LoopRubricAssessmentArgs): Promise<LoopRubricMeasurement>
  /** Compares the workspace with an earlier version, for an Improve goal. */
  compare(args: LoopRubricComparisonArgs): Promise<LoopRubricMeasurement>
  /** Judgments of a loop by `n.attempt`. */
  judgments(loopId: string): ReadonlyMap<string, LoopRubricJudgmentView[]>
}

type LoopRubricAssessorDeps = {
  database: LoopRecordsDatabase
  /** Tests pass a scripted one; no test starts a model. */
  cli?: LoopEvaluatorCli
  now?(): number
  newId?(): string
}

function unjudged(reason: string): LoopRubricMeasurement {
  return { value: { kind: 'unknown', reason }, feedback: null, judgmentId: null }
}

/** The code of the first thing that kept the outcome open. */
function unknownCode({ reasons, criteria }: RubricAssessment): string {
  const [first = 'not_judged'] = reasons
  const open = criteria.find(({ id, role, status }) =>
    first === 'scored_minimum_unknown'
      ? role === 'scored' && status === 'unknown'
      : first === `mandatory_unknown:${id}`
  )
  const code = open?.missingEvidence[0]?.code
  return open?.reason ? `${open.reason}${code ? `:${code}` : ''}` : first
}

function valueOf(
  assessment: RubricAssessment,
  needsPerson: string | null
): LoopRubricMeasurement['value'] {
  switch (assessment.outcome) {
    case 'pass':
      return { kind: 'pass' }
    case 'fail':
      return { kind: 'fail', detail: assessment.reasons[0] ?? 'rubric_failed' }
    case 'unknown':
      return {
        kind: 'unknown',
        reason:
          needsPerson === null ? unknownCode(assessment) : `${PERSON_NEEDED_PREFIX}${needsPerson}`
      }
  }
}

/**
 * Judges a rubric with one model call at a time, for as long as an answer could still change the
 * outcome. The host derives the outcome; the model only scores and cites. Whatever goes wrong,
 * budget and storage included, is unknown.
 */
export function createLoopRubricAssessor(deps: LoopRubricAssessorDeps): LoopRubricAssessor {
  const { database, cli = createLocalEvaluatorCli(), newId = randomUUID } = deps
  const store = new LoopRubricStore(database, deps.now, newId)

  const judge = async (
    args: LoopRubricAssessmentArgs,
    input: string
  ): Promise<LoopRubricMeasurement> => {
    const { loop, signalId, iteration, constraints } = args
    const { rubric, artifacts: selection } = args.rubric
    const binary = rubricAssessorBinary(loop.agent, loop.config.adaptive?.assessor)
    if (binary === null) {
      return unjudged('rubric-unsupported:assessor-agent')
    }
    const requirements = rubricPromptText(requirementsOf(args.rubric, args, database))
    if (requirements.trim() === '') {
      return unjudged('requirements-missing')
    }
    const artifacts = await collectRubricArtifacts(selection, {
      workspace: args.targets.workspace,
      trees: {
        before: iteration.treeBefore,
        // the state being judged, which a person may have edited since the iteration ended
        after: treeOfInput(input)
      },
      checks: selection.some(({ kind }) => kind === 'test-report')
        ? checkReports(args, args, args.checks, database)
        : []
    })
    const key: RubricMeasurementKey = {
      loopId: loop.id,
      signalId,
      n: iteration.n,
      attempt: iteration.attempt,
      binding: rubricBinding({
        rubric: args.rubric,
        requirements,
        objectiveRevision: args.objectiveRevision,
        scope: args.scope,
        input,
        assessor: binary,
        artifacts
      })
    }
    const judgmentId = newId()
    const { assessment, calls, stopped, isRefused, needsPerson } = await sampleRubric(
      { store, cli, binary, judgmentId, meter: args.meter, signal: args.signal },
      key,
      { rubric: args.rubric, requirements, artifacts, constraints }
    )
    if (stopped !== null && (!isRefused || calls.length === 0)) {
      return unjudged(stopped)
    }
    const draft = judgmentDraft(args, assessment, artifacts, calls)
    const canSupplyEvidence = draft.criteria.some(({ missingEvidence }) =>
      missingEvidence.some(({ code }) => code === 'not_found')
    )
    return {
      value:
        stopped === null ? valueOf(assessment, needsPerson) : { kind: 'unknown', reason: stopped },
      feedback:
        calls.length > 0 || canSupplyEvidence
          ? loopRubricFeedback(
              rubric,
              assessment,
              selection.flatMap((artifact) => ('path' in artifact ? [artifact] : []))
            )
          : null,
      judgmentId: store.saveJudgment(key, judgmentId, draft)
    }
  }

  /** Runs `measure` when the rubric can be judged here; whatever goes wrong is unknown. */
  const guarded = async <T extends LoopRubricMeasurementArgs>(
    args: T,
    measure: (args: T, input: string) => Promise<LoopRubricMeasurement>
  ): Promise<LoopRubricMeasurement> => {
    const assessor = rubricAssessorBinary(args.loop.agent, args.loop.config.adaptive?.assessor)
    const problem = rubricSetupProblem({
      config: args.loop.config,
      workspaceKind: args.loop.workspaceKind,
      agent: args.loop.agent,
      callsAreMetered: args.meter !== UNMETERED_CALLS,
      judgeReadsScreenshots: assessor === null ? false : LOOP_JUDGE_SUPPORT[assessor].readsPictures
    })
    if (problem) {
      return unjudged(`rubric-unsupported:${problem}`)
    }
    // evidence about an unidentified state never counts, so paying for it would be waste
    if (args.input === null) {
      return unjudged('workspace-unreadable')
    }
    return measure(args, args.input).catch(() => unjudged('judgment-not-saved'))
  }

  return {
    assess: (args) => guarded(args, judge),
    compare: (args) =>
      guarded(args, (request, input) =>
        compareVersions(request, input, database, { store, cli, judgmentId: newId() })
      ),
    judgments: (loopId) => store.judgments(loopId)
  }
}
