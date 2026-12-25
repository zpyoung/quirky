import {
  OBJECTIVE_METRIC_ID,
  type AdaptiveLoopConfig
} from '../../shared/fork-loops/adaptive-objective'
import {
  JUDGED_WORKSPACE_CHANGED,
  parseMetricReading,
  type NewLoopObservation,
  type ObservationValue
} from '../../shared/fork-loops/adaptive-observation'
import type { CheckOutcome, EvaluatorVerdict } from '../../shared/fork-loops/loop-types'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { isEvaluatorFailure } from './loop-evaluator'

// what a shell exits with when it cannot run the command at all
const COMMAND_NOT_RUNNABLE = new Set([126, 127])

type Probe =
  | { kind: 'command'; command: string; timeoutSeconds: number }
  | { kind: 'metric'; command: string; timeoutSeconds: number; field?: string; unit: string }
  | { kind: 'evaluator'; condition: string }

type Measurement = Pick<NewLoopObservation, 'value' | 'reliability' | 'outputTail'>

function probesById(adaptive: AdaptiveLoopConfig): Map<string, Probe> {
  const { objective } = adaptive
  const probes = new Map<string, Probe>()
  if (objective.kind === 'complete') {
    objective.signals.forEach(({ id, probe }) => probes.set(id, probe))
  } else {
    probes.set(OBJECTIVE_METRIC_ID, { kind: 'metric', ...objective.metric })
  }
  adaptive.constraints?.forEach(({ id, probe }) => probes.set(id, probe))
  return probes
}

function unavailable(reason: string, outputTail: string | null = null): Measurement {
  return { value: { kind: 'unknown', reason }, reliability: 'unavailable', outputTail }
}

function measurementOf(probe: Exclude<Probe, { kind: 'evaluator' }>, outcome: CheckOutcome) {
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

export type SignalObservationArgs = {
  loop: StoredLoop
  adaptive: AdaptiveLoopConfig
  signalIds: readonly string[]
  scope: string
  objectiveRevision: number
  /** The last settled iteration; an evaluator judges its output and has nothing to judge before. */
  iteration: StoredIteration | null
  lastAssistantMessage: string | undefined
  /** Whether the workspace is still as `iteration` left it; its output says nothing of any other. */
  isAsLeftBy(iteration: StoredIteration): Promise<boolean>
  input: string | null
  targets: LoopTargets | null
  tools: Pick<LoopEvidenceTools, 'runCheck' | 'evaluate'>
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
  const { iteration, targets, tools, signal } = args
  const measure = async (probe: Probe): Promise<Measurement> => {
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
      return judgementOf(
        await tools.evaluate({
          condition: probe.condition,
          agent: args.loop.agent,
          checkOutcome: iteration.check,
          outputTail: iteration.outputTail ?? '',
          signal,
          ...(args.lastAssistantMessage ? { lastAssistantMessage: args.lastAssistantMessage } : {})
        })
      )
    }
    const { command, timeoutSeconds } = probe
    const done = { check: { command, timeoutSeconds, runWhen: 'every-iteration' as const } }
    return measurementOf(
      probe,
      await tools.runCheck({ ...args.loop.config, done }, targets.check, signal)
    )
  }
  const observations: NewLoopObservation[] = []
  for (const signalId of args.signalIds) {
    const probe = probes.get(signalId)
    if (!probe) {
      continue
    }
    const measurement = await measure(probe)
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
        kind: probe.kind,
        subject: probe.kind === 'evaluator' ? probe.condition : probe.command
      },
      input: args.input,
      evidence: [
        ...(iteration ? [`iteration:${iteration.n}.${iteration.attempt}`] : []),
        ...(args.input === null ? [] : [args.input])
      ],
      ...measurement
    })
  }
  return observations
}
