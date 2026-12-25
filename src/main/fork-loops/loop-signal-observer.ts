import {
  OBJECTIVE_COMPARISON_ID,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type AdaptiveLoopConfig
} from '../../shared/fork-loops/adaptive-objective'
import {
  JUDGED_WORKSPACE_CHANGED,
  parseMetricReading,
  type NewLoopObservation,
  type ObservationValue
} from '../../shared/fork-loops/adaptive-observation'
import {
  incumbentEvidence,
  type VersionComparison
} from '../../shared/fork-loops/adaptive-version-comparison'
import { withinBounds } from '../../shared/fork-loops/adaptive-evidence-groups'
import { environmentEvidence } from '../../shared/fork-loops/loop-checkpoint-measures'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import type { CheckOutcome, EvaluatorVerdict } from '../../shared/fork-loops/loop-types'
import type { ComparisonConstraint } from '../../packages/plugin-sdk/objective-comparison'
import { UNMETERED_CALLS, type LoopCallMeter, type LoopMeteredCall } from './loop-call-meter'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { EVALUATOR_TIMEOUT_MS, isEvaluatorFailure } from './loop-evaluator'
import { hostCheckReports } from './loop-rubric-artifacts'
import type { LoopRubricMeasurement } from './loop-rubric-assessor'

// what a shell exits with when it cannot run the command at all
const COMMAND_NOT_RUNNABLE = new Set([126, 127])

type Probe =
  | { kind: 'command'; command: string; timeoutSeconds: number }
  | { kind: 'metric'; command: string; timeoutSeconds: number; field?: string; unit: string }
  | { kind: 'evaluator'; condition: string }
  | { kind: 'rubric'; rubric: LoopRubric }
  | { kind: 'comparison'; rubric: LoopRubric }

type Measurement = Pick<NewLoopObservation, 'value' | 'reliability' | 'outputTail'> & {
  judgmentId?: string
}
type ShellProbe = Extract<Probe, { command: string }>

function probesById(adaptive: AdaptiveLoopConfig): Map<string, Probe> {
  const { objective } = adaptive
  const probes = new Map<string, Probe>()
  if (objective.kind === 'complete') {
    objective.signals.forEach(({ id, probe }) => probes.set(id, probe))
  } else {
    probes.set(OBJECTIVE_METRIC_ID, { kind: 'metric', ...objective.metric })
    if (objective.kind === 'improve' && objective.comparison) {
      probes.set(OBJECTIVE_COMPARISON_ID, { kind: 'comparison', rubric: objective.comparison })
    }
    tradeoffMetrics(objective).forEach((metric) =>
      probes.set(metric.id, { kind: 'metric', ...metric })
    )
  }
  adaptive.constraints?.forEach(({ id, probe }) => probes.set(id, probe))
  return probes
}

function unavailable(reason: string, outputTail: string | null = null): Measurement {
  return { value: { kind: 'unknown', reason }, reliability: 'unavailable', outputTail }
}

function measurementOf(probe: ShellProbe, outcome: CheckOutcome) {
  const outputTail = [outcome.stdoutTail, outcome.stderrTail].filter(Boolean).join('\n')
  if (!outcome.ran || outcome.exitCode === null || outcome.timedOut) {
    return unavailable(outcome.error ?? 'the command did not finish', outputTail)
  }
  if (COMMAND_NOT_RUNNABLE.has(outcome.exitCode)) {
    return unavailable(`the command could not run (exit code ${outcome.exitCode})`, outputTail)
  }
  if (probe.kind === 'command') {
    const value: ObservationValue = outcome.pass
      ? { kind: 'pass' }
      : { kind: 'fail', detail: `exit code ${outcome.exitCode}` }
    return { value, reliability: 'deterministic' as const, outputTail }
  }
  if (!outcome.pass) {
    return unavailable(`the metric command failed (exit code ${outcome.exitCode})`, outputTail)
  }
  const reading = parseMetricReading(outcome.stdoutTail, probe.field)
  return reading === null
    ? unavailable('the metric command printed no reading', outputTail)
    : {
        value: { kind: 'reading' as const, value: reading, unit: probe.unit },
        reliability: 'sampled' as const,
        outputTail
      }
}

function judgementOf(verdict: EvaluatorVerdict): Measurement {
  if (isEvaluatorFailure(verdict)) {
    return unavailable(verdict.reason)
  }
  return {
    value: verdict.verdict === 'met' ? { kind: 'pass' } : { kind: 'fail', detail: verdict.reason },
    reliability: 'judged',
    outputTail: null
  }
}

function rubricMeasurementOf(measured: LoopRubricMeasurement): Measurement {
  return {
    value: measured.value,
    reliability: measured.value.kind === 'unknown' ? 'unavailable' : 'judged',
    outputTail: measured.feedback,
    ...(measured.judgmentId === null ? {} : { judgmentId: measured.judgmentId })
  }
}

function subjectOf(probe: Probe): string {
  switch (probe.kind) {
    case 'evaluator':
      return probe.condition
    case 'comparison':
      return `comparison:${probe.rubric.rubric.id}@${probe.rubric.rubric.revision}`
    case 'rubric':
      return `rubric:${probe.rubric.rubric.id}@${probe.rubric.rubric.revision}`
    default:
      return probe.command
  }
}

/** The hard constraints this round has already measured, for a rubric to respect. */
function measuredConstraints(
  adaptive: AdaptiveLoopConfig,
  observations: readonly NewLoopObservation[]
): ComparisonConstraint[] {
  return (adaptive.constraints ?? []).flatMap<ComparisonConstraint>(({ id, probe }) => {
    const value = observations.find(({ signalId }) => signalId === id)?.value
    if (!value) {
      return []
    }
    if (value.kind === 'unknown') {
      return [{ id, status: 'unknown', reason: 'not_measured' }]
    }
    const holds =
      value.kind === 'pass' ||
      (value.kind === 'reading' &&
        probe.kind === 'metric' &&
        withinBounds(value.value, probe.bounds))
    return [{ id, status: holds ? 'passed' : 'failed', reason: null }]
  })
}

export type SignalObservationArgs = {
  loop: StoredLoop
  adaptive: AdaptiveLoopConfig
  signalIds: readonly string[]
  /** The versions a comparison is about. */
  compare?: VersionComparison
  scope: string
  objectiveRevision: number
  /** The last settled iteration; an evaluator judges its output and has nothing to judge before. */
  iteration: StoredIteration | null
  lastAssistantMessage: string | undefined
  /** Whether the workspace is still as `iteration` left it; its output says nothing of any other. */
  isAsLeftBy(iteration: StoredIteration): Promise<boolean>
  input: string | null
  /** The machine this round runs on, for a goal that compares results. */
  environment?: string | null
  targets: LoopTargets | null
  tools: Pick<LoopEvidenceTools, 'runCheck' | 'evaluate' | 'assessRubric' | 'compareVersions'>
  /** Pays for every call; absent on a loop with no budget ledger. */
  meter?: LoopCallMeter
  signal: AbortSignal
  now(): number
}

/**
 * Measures each signal once on the loop's own host and reports what was seen. Anything that could
 * not be measured is an `unknown` observation with its reason, never a zero, a pass or a failure.
 * Returns null when `signal` aborts, because a partial round is not evidence.
 */
export async function observeSignals(
  args: SignalObservationArgs
): Promise<NewLoopObservation[] | null> {
  const probes = probesById(args.adaptive)
  const { iteration, targets, tools, signal, meter = UNMETERED_CALLS } = args
  const observations: NewLoopObservation[] = []
  const pay = async (
    call: LoopMeteredCall,
    execute: Parameters<typeof meter.run<Measurement>>[1]
  ): Promise<Measurement> => {
    const paid = await meter.run(call, execute)
    return paid.ok ? paid.value : unavailable(`budget-refused: ${paid.refusal}`)
  }
  const measure = async (signalId: string, probe: Probe): Promise<Measurement> => {
    if (!targets) {
      return unavailable('the workspace is unavailable')
    }
    if (probe.kind === 'evaluator') {
      if (!iteration) {
        return unavailable('no iteration has finished yet')
      }
      if (!(await args.isAsLeftBy(iteration))) {
        return unavailable(JUDGED_WORKSPACE_CHANGED)
      }
      return pay({ kind: 'evaluator', signalId, timeoutMs: EVALUATOR_TIMEOUT_MS }, async (grant) =>
        judgementOf(
          await tools.evaluate({
            condition: probe.condition,
            agent: args.loop.agent,
            checkOutcome: iteration.check,
            outputTail: iteration.outputTail ?? '',
            signal,
            ...(args.meter ? { grant } : {}),
            ...(args.lastAssistantMessage
              ? { lastAssistantMessage: args.lastAssistantMessage }
              : {})
          })
        )
      )
    }
    if (probe.kind === 'rubric') {
      if (!tools.assessRubric) {
        return unavailable('this host cannot judge a rubric')
      }
      return iteration
        ? rubricMeasurementOf(
            await tools.assessRubric({
              loop: args.loop,
              signalId,
              rubric: probe.rubric,
              objectiveRevision: args.objectiveRevision,
              scope: args.scope,
              iteration,
              input: args.input,
              targets,
              constraints: measuredConstraints(args.adaptive, observations),
              checks: hostCheckReports(observations),
              meter,
              signal
            })
          )
        : unavailable('no iteration has finished yet')
    }
    if (probe.kind === 'comparison') {
      if (!tools.compareVersions || !args.compare || !iteration) {
        return unavailable('this host cannot compare versions')
      }
      return rubricMeasurementOf(
        await tools.compareVersions({
          loop: args.loop,
          signalId,
          rubric: probe.rubric,
          objectiveRevision: args.objectiveRevision,
          scope: args.scope,
          iteration,
          input: args.input,
          targets,
          compare: args.compare,
          meter,
          signal
        })
      )
    }
    const { command, timeoutSeconds } = probe
    const done = { check: { command, timeoutSeconds, runWhen: 'every-iteration' as const } }
    return pay({ kind: 'check', signalId, timeoutMs: timeoutSeconds * 1000 }, async () =>
      measurementOf(
        probe,
        await tools.runCheck({ ...args.loop.config, done }, targets.check, signal)
      )
    )
  }
  // rubrics go last, so a constraint that already failed can spare the model call
  const isRubric = (signalId: string): boolean => probes.get(signalId)?.kind === 'rubric'
  const ordered = args.signalIds.toSorted((a, b) => Number(isRubric(a)) - Number(isRubric(b)))
  for (const signalId of ordered) {
    const probe = probes.get(signalId)
    if (!probe) {
      continue
    }
    const { judgmentId, ...measurement } = await measure(signalId, probe)
    if (signal.aborted) {
      return null
    }
    observations.push({
      at: args.now(),
      iteration: iteration && { n: iteration.n, attempt: iteration.attempt },
      scope: args.scope,
      objectiveRevision: args.objectiveRevision,
      signalId,
      source: {
        kind: probe.kind === 'comparison' ? 'rubric' : probe.kind,
        subject: subjectOf(probe)
      },
      input: args.input,
      evidence: [
        ...(iteration ? [`iteration:${iteration.n}.${iteration.attempt}`] : []),
        ...(args.input === null ? [] : [args.input]),
        ...(args.environment ? [environmentEvidence(args.environment)] : []),
        ...(probe.kind === 'comparison' && args.compare
          ? [incumbentEvidence(args.compare.incumbent.input)]
          : []),
        ...(judgmentId === undefined ? [] : [`rubric:${judgmentId}`])
      ],
      ...measurement
    })
  }
  return observations
}
