import { randomUUID } from 'node:crypto'
import type { ComparisonConstraint } from '../../packages/plugin-sdk/objective-comparison'
import {
  LOOP_EVIDENCE_SCOPE,
  queueClaimKey
} from '../../shared/fork-loops/adaptive-evidence-groups'
import type { ObservationValue } from '../../shared/fork-loops/adaptive-observation'
import { redactLoopAttemptText } from '../../shared/fork-loops/loop-attempt'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import { loopRubricFeedback } from '../../shared/fork-loops/loop-rubric-feedback'
import type { LoopRubricJudgmentView } from '../../shared/fork-loops/loop-rubric-judgment'
import { rubricSetupProblem } from '../../shared/fork-loops/loop-rubric-setup'
import {
  assessRubric,
  nextAssessmentStep,
  type RubricAssessment,
  type RubricDefinition
} from '../../shared/fork-loops/rubric-assessment'
import { UNMETERED_CALLS, type LoopCallMeter } from './loop-call-meter'
import {
  QUEUE_COLUMNS,
  toQueueItem,
  type LoopDatabase,
  type StoredIteration,
  type StoredLoop
} from './loop-database'
import type { LoopTargets } from './loop-driver-types'
import {
  createLocalEvaluatorCli,
  EVALUATOR_TIMEOUT_MS,
  evaluatorCliForAgent,
  type LoopEvaluatorCli
} from './loop-evaluator'
import { readObservations } from './loop-objective-records'
import {
  collectRubricArtifacts,
  hostCheckReports,
  rubricPromptText,
  type CollectedRubricArtifact,
  type HostCheckReport
} from './loop-rubric-artifacts'
import { buildRubricPrompt } from './loop-rubric-prompt'
import { askRubricAssessor, reportNothingSent, RUBRIC_CALL_ABORTED } from './loop-rubric-runner'
import {
  LoopRubricStore,
  rubricBinding,
  type RubricJudgmentDraft,
  type RubricMeasurementKey,
  type StoredRubricCall
} from './loop-rubric-store'

const TREE_INPUT = 'tree:'

export type LoopRubricAssessmentArgs = {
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
  /**
   * The hard constraints measured in this round. One that is absent is not passed: the decision
   * checks every constraint itself against the same workspace state.
   */
  constraints: ComparisonConstraint[]
  /** What the host's commands printed in this round. */
  checks: HostCheckReport[]
  /** Every model call goes through this, or it isn't made. */
  meter: LoopCallMeter
  signal: AbortSignal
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
  /** Judgments of a loop by `n.attempt`. */
  judgments(loopId: string): ReadonlyMap<string, LoopRubricJudgmentView[]>
}

export type LoopRubricAssessorDeps = {
  database: Pick<LoopDatabase, 'connection' | 'write'>
  /** Tests pass a scripted one; no test starts a model. */
  cli?: LoopEvaluatorCli
  now?(): number
  newId?(): string
}

function unjudged(reason: string): LoopRubricMeasurement {
  return { value: { kind: 'unknown', reason }, feedback: null, judgmentId: null }
}

/** What the work must achieve: the rubric's own text, else the prompt or queue items in scope. */
function requirementsOf(
  { loop, rubric, scope }: LoopRubricAssessmentArgs,
  database: LoopRubricAssessorDeps['database']
): string {
  const { promptSource } = loop.config
  if (rubric.requirements !== undefined) {
    return rubric.requirements
  }
  if (promptSource.kind === 'repeat') {
    return promptSource.body
  }
  return database
    .connection()
    .prepare(`SELECT ${QUEUE_COLUMNS} FROM queue_items WHERE loop_id = ? ORDER BY position ASC`)
    .all(loop.id)
    .map(toQueueItem)
    .filter((item) => scope === LOOP_EVIDENCE_SCOPE || queueClaimKey(item) === scope)
    .map(({ body }) => body)
    .join('\n\n')
}

/** Every command the loop configures, with its last run on the state being judged. */
function checkReports(
  { loop, scope, iteration, input, checks }: LoopRubricAssessmentArgs,
  database: LoopRubricAssessorDeps['database']
): HostCheckReport[] {
  const { adaptive } = loop.config
  const signals = adaptive?.objective.kind === 'complete' ? adaptive.objective.signals : []
  const earlier = hostCheckReports(
    readObservations(database.connection(), loop.id).filter(
      (seen) =>
        seen.input === input &&
        seen.scope === scope &&
        seen.iteration?.n === iteration.n &&
        seen.iteration.attempt === iteration.attempt &&
        seen.objectiveRevision >= (loop.objective?.since[seen.signalId] ?? Infinity)
    )
  )
  return [...signals, ...(adaptive?.constraints ?? [])].flatMap(({ id, probe }) =>
    probe.kind === 'command' || probe.kind === 'metric'
      ? [
          checks.find(({ signalId }) => signalId === id) ??
            earlier.findLast(({ signalId }) => signalId === id) ?? {
              signalId: id,
              value: null,
              outputTail: null
            }
        ]
      : []
  )
}

function countsAsSample(call: StoredRubricCall, { n, attempt }: RubricMeasurementKey): boolean {
  if (call.answers !== null) {
    return true
  }
  // an outage uses up this iteration's samples only, or it would leave unchanged work unknown for good
  return call.n === n && call.attempt === attempt && call.failure !== RUBRIC_CALL_ABORTED
}

/** Whether judging could still end in a pass with the evidence that exists. */
function evidenceSuffices(rubric: RubricDefinition, { criteria }: RubricAssessment): boolean {
  const judgeable = criteria.filter(({ missingEvidence }) => missingEvidence.length === 0)
  const count = (from: typeof criteria, wanted: string): number =>
    from.filter(({ role }) => role === wanted).length
  return (
    count(judgeable, 'mandatory') === count(criteria, 'mandatory') &&
    count(judgeable, 'scored') >= rubric.minimumScored
  )
}

function shouldAsk(
  { rubric, maxSamples }: LoopRubric,
  assessment: RubricAssessment,
  calls: readonly StoredRubricCall[]
): boolean {
  if (calls.some(({ answers }) => answers !== null)) {
    const spent = { samplesUsed: calls.length, maxSamples, allowanceLeft: true }
    return nextAssessmentStep(assessment, spent) === 'reassess'
  }
  return (
    assessment.outcome === 'unknown' &&
    !assessment.reasons.some((reason) => reason.startsWith('constraint_unknown:')) &&
    evidenceSuffices(rubric, assessment) &&
    calls.length < maxSamples
  )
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

function valueOf(assessment: RubricAssessment): LoopRubricMeasurement['value'] {
  switch (assessment.outcome) {
    case 'pass':
      return { kind: 'pass' }
    case 'fail':
      return { kind: 'fail', detail: assessment.reasons[0] ?? 'rubric_failed' }
    case 'unknown':
      return { kind: 'unknown', reason: unknownCode(assessment) }
  }
}

function judgmentDraft(
  args: LoopRubricAssessmentArgs,
  assessment: RubricAssessment,
  artifacts: readonly CollectedRubricArtifact[],
  calls: readonly StoredRubricCall[]
): RubricJudgmentDraft {
  const { rubric } = args.rubric
  const names = new Map(rubric.criteria.map(({ id, name }) => [id, name]))
  return {
    signalId: args.signalId,
    rubricId: rubric.id,
    rubricRevision: rubric.revision,
    objectiveRevision: args.objectiveRevision,
    outcome: assessment.outcome,
    reasons: assessment.reasons,
    criteria: assessment.criteria.map(({ judgments, ...result }) => {
      const typical = judgments.find(
        ({ status, score }) => status === result.status && score !== null
      )
      return {
        ...result,
        name: names.get(result.id) ?? result.id,
        score: typical?.score ?? null,
        rationale: redactLoopAttemptText(typical?.rationale ?? null),
        evidence: typical?.evidence ?? []
      }
    }),
    artifacts: artifacts.map(({ id, kind, digest, unavailable }) => ({
      id,
      kind,
      digest,
      unavailable
    })),
    assessor: {
      binary: evaluatorCliForAgent(args.loop.agent),
      model: calls.findLast(({ model }) => model !== null)?.model ?? null
    },
    callIds: calls.map(({ id }) => id)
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
    const { loop, signalId, iteration, constraints, signal } = args
    const { rubric, artifacts: selection } = args.rubric
    const binary = evaluatorCliForAgent(loop.agent)
    const requirements = rubricPromptText(requirementsOf(args, database))
    if (requirements.trim() === '') {
      return unjudged('requirements-missing')
    }
    const artifacts = await collectRubricArtifacts(selection, {
      workspace: args.targets.workspace,
      trees: {
        before: iteration.treeBefore,
        // the state being judged, which a person may have edited since the iteration ended
        after: input.startsWith(TREE_INPUT) ? input.slice(TREE_INPUT.length) : null
      },
      checks: selection.some(({ kind }) => kind === 'test-report')
        ? checkReports(args, database)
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
    const calls = store.calls(key).filter((call) => countsAsSample(call, key))
    const assess = (): RubricAssessment =>
      assessRubric({
        rubric,
        artifacts,
        constraints,
        samples: calls.map(({ answers }) => answers)
      })
    let assessment = assess()
    let refusal: string | null = null
    while (shouldAsk(args.rubric, assessment, calls)) {
      if (signal.aborted) {
        return unjudged(RUBRIC_CALL_ABORTED)
      }
      const paid = await args.meter.run(
        { kind: 'evaluator', signalId, timeoutMs: EVALUATOR_TIMEOUT_MS },
        async (grant) => {
          let callId: string
          try {
            callId = store.startCall(key, judgmentId, binary)
          } catch (error) {
            reportNothingSent(grant)
            throw error
          }
          const result = await askRubricAssessor({
            cli,
            binary,
            grant,
            signal,
            buildPrompt: (nonce) => buildRubricPrompt({ nonce, requirements, rubric, artifacts })
          })
          if (!store.settleCall(loop.id, callId, result)) {
            throw new Error(`Rubric call ${callId} was already settled`)
          }
          return callId
        }
      )
      if (signal.aborted) {
        return unjudged(RUBRIC_CALL_ABORTED)
      }
      if (!paid.ok) {
        refusal = paid.refusal
        break
      }
      const made = store.calls(key).find(({ id }) => id === paid.value)
      if (!made) {
        return unjudged('judgment-not-saved')
      }
      calls.push(made)
      assessment = assess()
    }
    if (refusal !== null && calls.length === 0) {
      return unjudged(`budget-refused: ${refusal}`)
    }
    const draft = judgmentDraft(args, assessment, artifacts, calls)
    const canSupplyEvidence = draft.criteria.some(({ missingEvidence }) =>
      missingEvidence.some(({ code }) => code === 'not_found')
    )
    return {
      value:
        refusal === null
          ? valueOf(assessment)
          : { kind: 'unknown', reason: `budget-refused: ${refusal}` },
      feedback:
        calls.length > 0 || canSupplyEvidence
          ? loopRubricFeedback(
              rubric,
              assessment,
              selection.flatMap((artifact) => (artifact.kind === 'text' ? [artifact.path] : []))
            )
          : null,
      judgmentId: store.saveJudgment(key, judgmentId, draft)
    }
  }

  return {
    async assess(args) {
      const problem = rubricSetupProblem({
        config: args.loop.config,
        workspaceKind: args.loop.workspaceKind,
        agent: args.loop.agent,
        callsAreMetered: args.meter !== UNMETERED_CALLS
      })
      if (problem) {
        return unjudged(`rubric-unsupported:${problem}`)
      }
      // evidence about an unidentified state never counts, so paying for it would be waste
      if (args.input === null) {
        return unjudged('workspace-unreadable')
      }
      return judge(args, args.input).catch(() => unjudged('judgment-not-saved'))
    },
    judgments: (loopId) => store.judgments(loopId)
  }
}
