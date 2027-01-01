import type { ComparisonConstraint } from '../../packages/plugin-sdk/objective-comparison'
import type { LoopBudgetRefusal } from '../../shared/fork-loops/loop-budget-allocation'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import {
  assessRubric,
  nextAssessmentStep,
  personNeededFor,
  type RubricAssessment,
  type RubricDefinition
} from '../../shared/fork-loops/rubric-assessment'
import type { LoopCallMeter } from './loop-call-meter'
import {
  EVALUATOR_TIMEOUT_MS,
  type LoopEvaluatorBinary,
  type LoopEvaluatorCli
} from './loop-evaluator'
import type { CollectedRubricArtifact } from './loop-rubric-artifacts'
import { buildRubricPrompt, parseRubricAnswers, storableRubricAnswers } from './loop-rubric-prompt'
import {
  askRubricAssessor,
  reportNothingSent,
  RUBRIC_CALL_ABORTED,
  RUBRIC_PICTURES_MISSED
} from './loop-rubric-runner'
import type {
  LoopRubricStore,
  RubricCallPurpose,
  RubricMeasurementKey,
  StoredRubricCall
} from './loop-rubric-store'

/** What every call of one measurement shares. */
export type RubricCallContext = {
  store: LoopRubricStore
  cli: LoopEvaluatorCli
  binary: LoopEvaluatorBinary
  judgmentId: string
  meter: LoopCallMeter
  signal: AbortSignal
}

/** `stopped` is why no answer was asked for or kept; what was answered before still counts. */
type RubricCallOutcome =
  | { ok: true; call: StoredRubricCall }
  | { ok: false; stopped: string; refusal?: LoopBudgetRefusal }

/** Makes one paid call, recorded before it starts and settled with only what may be kept of it. */
export async function askRecorded(
  context: RubricCallContext,
  key: RubricMeasurementKey,
  purpose: RubricCallPurpose,
  question: Pick<
    Parameters<typeof askRubricAssessor>[0],
    'buildPrompt' | 'readAnswers' | 'pictures'
  >
): Promise<RubricCallOutcome> {
  const { store, cli, binary, judgmentId, meter, signal } = context
  const aborted: RubricCallOutcome = { ok: false, stopped: RUBRIC_CALL_ABORTED }
  if (signal.aborted) {
    return aborted
  }
  const paid = await meter.run(
    { kind: 'evaluator', signalId: key.signalId, timeoutMs: EVALUATOR_TIMEOUT_MS, agent: binary },
    async (grant) => {
      let callId: string
      try {
        callId = store.startCall(key, judgmentId, binary, purpose)
      } catch (error) {
        reportNothingSent(grant)
        throw error
      }
      const result = await askRubricAssessor({ cli, binary, grant, signal, ...question })
      if (!store.settleCall(key.loopId, callId, result)) {
        throw new Error(`Rubric call ${callId} was already settled`)
      }
      return callId
    }
  )
  if (signal.aborted) {
    return aborted
  }
  if (!paid.ok) {
    return { ok: false, stopped: `budget-refused: ${paid.refusal}`, refusal: paid.refusal }
  }
  const call = store.calls(key, purpose).find(({ id }) => id === paid.value)
  return call ? { ok: true, call } : { ok: false, stopped: 'judgment-not-saved' }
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

/** Without a person, a judge that can't see pictures would be paid for again in every round. */
function missedPictures(calls: readonly StoredRubricCall[]): string | null {
  return calls.every(({ answers }) => answers === null) &&
    calls.some(({ failure }) => failure === RUBRIC_PICTURES_MISSED)
    ? RUBRIC_PICTURES_MISSED
    : null
}

type RubricSample = {
  assessment: RubricAssessment
  calls: StoredRubricCall[]
  /** Why judging stopped before it was settled; null when it ran its course. */
  stopped: string | null
  isRefused: boolean
  /** The code of what only a person can settle. */
  needsPerson: string | null
}

/** Judges one version, one call at a time, for as long as an answer could still change the outcome. */
export async function sampleRubric(
  context: RubricCallContext,
  key: RubricMeasurementKey,
  subject: {
    rubric: LoopRubric
    requirements: string
    artifacts: readonly CollectedRubricArtifact[]
    constraints: readonly ComparisonConstraint[]
  }
): Promise<RubricSample> {
  const { requirements, artifacts, constraints } = subject
  const { rubric } = subject.rubric
  const calls = context.store.calls(key).filter((call) => countsAsSample(call, key))
  const assess = (): RubricAssessment =>
    assessRubric({ rubric, artifacts, constraints, samples: calls.map(({ answers }) => answers) })
  let assessment = assess()
  while (shouldAsk(subject.rubric, assessment, calls)) {
    const asked = await askRecorded(context, key, 'absolute', {
      buildPrompt: (nonce) => buildRubricPrompt({ nonce, requirements, rubric, artifacts }),
      pictures: artifacts.flatMap(({ picture }) => picture ?? []),
      readAnswers: (reply, nonce) => {
        const answers = parseRubricAnswers(reply, nonce)
        return answers && storableRubricAnswers(answers, rubric, artifacts)
      }
    })
    if (!asked.ok) {
      return {
        assessment,
        calls,
        stopped: asked.stopped,
        isRefused: asked.refusal !== undefined,
        needsPerson: null
      }
    }
    calls.push(asked.call)
    assessment = assess()
  }
  const spent = {
    samplesUsed: calls.length,
    maxSamples: subject.rubric.maxSamples,
    allowanceLeft: true
  }
  return {
    assessment,
    calls,
    stopped: null,
    isRefused: false,
    needsPerson: personNeededFor(assessment, spent) ?? missedPictures(calls)
  }
}
