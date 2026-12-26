import {
  ADAPTIVE_LOOP_VERSION,
  AdaptiveLoopConfigSchema,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type AcceptanceSignal,
  type AdaptiveLoopConfig,
  type HardConstraint,
  type LoopObjective,
  type ObjectiveMetric
} from '../../../../shared/fork-loops/adaptive-objective'
import {
  LoopBudgetConfigSchema,
  type LoopBudgetConfig
} from '../../../../shared/fork-loops/loop-budget-config'
import type { LoopAgentPlan } from '../../../../shared/fork-loops/loop-agent-plan'
import type { LoopCheckpointPolicy } from '../../../../shared/fork-loops/loop-checkpoint-policy'
import type { LoopRaceConfig } from '../../../../shared/fork-loops/loop-race-config'
import type { LoopRubric } from '../../../../shared/fork-loops/loop-rubric'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import {
  canProveQueueItems,
  draftLines,
  isLineCommand,
  type AdaptiveDraft,
  type AdaptiveFieldError
} from './adaptive-draft-state'
import { agentPlanFrom } from './agent-plan-draft'
import { nextFreeId } from './next-free-id'
import { raceConfigFrom } from './race-draft'
import { checkpointsFrom } from './recovery-choice'
import { rubricFromDraft } from './rubric-from-draft'
import { tradeoffsFrom } from './tradeoffs-from-draft'

const DEFAULT_TIMEOUT_SECONDS = 300

/** The field that a schema issue is shown beside; any other issue is about the goal as a whole. */
const FIELD_ERROR_BY_PATH: Record<string, AdaptiveFieldError> = {
  'objective.metric.command': 'metricCommand',
  'objective.metric.unit': 'metricUnit',
  'objective.metric.confirmReadings': 'confirmReadings',
  'objective.minimumChange': 'minimumChange',
  'objective.target': 'target',
  'objective.healthy': 'healthy',
  'objective.healthy.min': 'healthy',
  'objective.healthy.max': 'healthy',
  'objective.sampleEveryMinutes': 'sampleEveryMinutes',
  'objective.recovery.consecutiveSamples': 'recoverySamples',
  maxResets: 'maxResets',
  maxConcurrency: 'maxConcurrency',
  'finalChecks.costUsd': 'finalCheckCostUsd',
  'finalChecks.activeMinutes': 'finalCheckMinutes'
}

type StoredGoal = {
  adaptive?: AdaptiveLoopConfig
  budget?: LoopBudgetConfig
  checkpoints?: LoopCheckpointPolicy
  agents?: LoopAgentPlan
  race?: LoopRaceConfig
  resetApproval?: LoopConfig['resetApproval']
}

export type AdaptiveBuild =
  | {
      adaptive: AdaptiveLoopConfig
      budget?: LoopBudgetConfig
      checkpoints?: LoopCheckpointPolicy
      agents?: LoopAgentPlan
      race?: LoopRaceConfig
      resetApproval?: LoopConfig['resetApproval']
    }
  | { errors: ReadonlySet<AdaptiveFieldError> }

/** Empty text means "unset"; other text that is not a number is left for the schema to reject. */
function optionalNumber(text: string): number | undefined {
  return text.trim() === '' ? undefined : Number(text)
}

function addFieldErrors(
  issues: readonly { path: readonly PropertyKey[] }[],
  errors: Set<AdaptiveFieldError>
): void {
  for (const { path } of issues) {
    const field = FIELD_ERROR_BY_PATH[path.join('.')]
    if (field) {
      errors.add(field)
    }
  }
}

function commandProbe(command: string) {
  return { kind: 'command' as const, command, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS }
}

/** The done check of a Standard loop becomes a stored signal, so the form keeps all of it. */
function carriedSignals(
  { carriedCheck, checks }: AdaptiveDraft,
  existing: readonly AcceptanceSignal[],
  taken: Set<string>
): AcceptanceSignal[] {
  if (!carriedCheck) {
    return []
  }
  const { command, timeoutSeconds, runWhen } = carriedCheck
  const isWanted = !isLineCommand(command) || draftLines(checks).includes(command)
  const isStored = existing.some(
    ({ probe }) => probe.kind === 'command' && probe.command === command
  )
  return isWanted && !isStored
    ? [
        {
          id: nextFreeId('check', taken),
          required: true,
          runWhen,
          probe: { kind: 'command', command, timeoutSeconds }
        }
      ]
    : []
}

function storedSignals(stored: StoredGoal): AcceptanceSignal[] {
  const objective = stored.adaptive?.objective
  return objective?.kind === 'complete' ? objective.signals : []
}

/** The rubric the goal had, also when the person just chose another kind of goal for it. */
function storedRubricOf(stored: StoredGoal): LoopRubric | undefined {
  const objective = stored.adaptive?.objective
  return objective?.kind === 'improve'
    ? objective.comparison
    : storedSignals(stored).flatMap(({ probe }) =>
        probe.kind === 'rubric' ? [probe.rubric] : []
      )[0]
}

function rubricFrom(
  draft: AdaptiveDraft,
  stored: StoredGoal,
  errors: Set<AdaptiveFieldError>
): LoopRubric | undefined {
  const built = rubricFromDraft(draft.rubric, storedRubricOf(stored), draft.goal === 'improve')
  if ('error' in built) {
    errors.add(built.error)
    return undefined
  }
  return built.rubric
}

function signalsFrom(
  draft: AdaptiveDraft,
  stored: StoredGoal,
  taken: Set<string>,
  errors: Set<AdaptiveFieldError>
): AcceptanceSignal[] {
  const kept = storedSignals(stored)
  const existing = [...kept, ...carriedSignals(draft, kept, taken)]
  const wasOnClaim = existing
    .filter(({ probe }) => probe.kind === 'command')
    .every(({ runWhen }) => runWhen === 'on-claim')
  const runWhen: AcceptanceSignal['runWhen'] = draft.checksOnClaim ? 'on-claim' : 'every-iteration'
  const timing = wasOnClaim === draft.checksOnClaim ? {} : { runWhen }
  const checks = draftLines(draft.checks).flatMap<AcceptanceSignal>((command) => {
    const matches = existing.filter(
      ({ probe }) => probe.kind === 'command' && probe.command === command
    )
    return matches.length > 0
      ? matches.map((match) => ({ ...match, ...timing }))
      : [{ id: nextFreeId('check', taken), required: true, runWhen, probe: commandProbe(command) }]
  })
  const scripts = existing
    .filter(({ probe }) => probe.kind === 'command' && !isLineCommand(probe.command))
    .map((script) => ({ ...script, ...timing }))

  const condition = draft.judgedCondition.trim()
  const [judged, ...otherJudged] = existing.filter(({ probe }) => probe.kind === 'evaluator')
  const evaluators: AcceptanceSignal[] = [
    ...(condition === ''
      ? []
      : [
          {
            ...(judged ?? {
              id: nextFreeId('condition', taken),
              required: true,
              runWhen: 'every-iteration' as const
            }),
            probe: { kind: 'evaluator' as const, condition }
          }
        ]),
    ...otherJudged
  ]

  const [judgedByRubric, ...otherRubrics] = existing.filter(({ probe }) => probe.kind === 'rubric')
  const rubric = rubricFrom(draft, stored, errors)
  const rubrics: AcceptanceSignal[] = [
    ...(rubric
      ? [
          {
            ...(judgedByRubric ?? {
              id: nextFreeId('rubric', taken),
              required: true,
              runWhen: 'every-iteration' as const
            }),
            probe: { kind: 'rubric' as const, rubric }
          }
        ]
      : []),
    ...otherRubrics
  ]
  return [...checks, ...scripts, ...evaluators, ...rubrics]
}

function metricFrom(draft: AdaptiveDraft, stored: StoredGoal): ObjectiveMetric {
  const objective = stored.adaptive?.objective
  const before = objective && objective.kind !== 'complete' ? objective.metric : undefined
  const {
    field: _field,
    confirmReadings: _confirm,
    ...kept
  } = before ?? {
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS
  }
  const field = draft.metricField.trim()
  const confirmReadings = optionalNumber(draft.confirmReadings)
  return {
    ...kept,
    command: draft.metricCommand.trim(),
    unit: draft.metricUnit.trim(),
    ...(field === '' ? {} : { field }),
    ...(confirmReadings === undefined ? {} : { confirmReadings })
  }
}

function objectiveFrom(
  draft: AdaptiveDraft,
  stored: StoredGoal,
  taken: Set<string>,
  errors: Set<AdaptiveFieldError>
): LoopObjective {
  const before = stored.adaptive?.objective
  switch (draft.goal) {
    case 'complete': {
      const signals = signalsFrom(draft, stored, taken, errors)
      if (!signals.some(({ required }) => required)) {
        errors.add('checks')
      }
      return { ...(before?.kind === 'complete' ? before : {}), kind: 'complete', signals }
    }
    case 'improve': {
      const target = optionalNumber(draft.target)
      const comparison = rubricFrom(draft, stored, errors)
      const tradeoffs = tradeoffsFrom(draft, before, () => nextFreeId('tradeoff', taken))
      if (tradeoffs === null) {
        errors.add('tradeoffs')
      }
      return {
        kind: 'improve',
        metric: metricFrom(draft, stored),
        direction: draft.better === 'higher' ? 'increase' : 'decrease',
        minimumChange: optionalNumber(draft.minimumChange) ?? Number.NaN,
        ...(target === undefined ? {} : { target }),
        ...(tradeoffs ? { tradeoffs } : {}),
        ...(comparison ? { comparison } : {})
      }
    }
    case 'maintain': {
      const min = optionalNumber(draft.healthyMin)
      const max = optionalNumber(draft.healthyMax)
      return {
        kind: 'maintain',
        metric: metricFrom(draft, stored),
        healthy: {
          ...(min === undefined ? {} : { min }),
          ...(max === undefined ? {} : { max })
        },
        sampleEveryMinutes: optionalNumber(draft.sampleEveryMinutes) ?? Number.NaN,
        recovery: {
          ...(before?.kind === 'maintain' ? before.recovery : {}),
          consecutiveSamples: optionalNumber(draft.recoverySamples) ?? Number.NaN
        }
      }
    }
  }
}

function constraintsFrom(
  draft: AdaptiveDraft,
  stored: StoredGoal,
  taken: Set<string>
): HardConstraint[] {
  const existing = stored.adaptive?.constraints ?? []
  return [
    ...draftLines(draft.constraints).flatMap<HardConstraint>((command) => {
      const matches = existing.filter(
        ({ probe }) => probe.kind === 'command' && probe.command === command
      )
      return matches.length > 0
        ? matches
        : [{ id: nextFreeId('constraint', taken), probe: commandProbe(command) }]
    }),
    // the form has no field for a bounded number or a longer script, so each stays as it is
    ...existing.filter(({ probe }) => probe.kind === 'metric' || !isLineCommand(probe.command))
  ]
}

function budgetFrom(
  draft: AdaptiveDraft,
  stored: LoopBudgetConfig | undefined,
  errors: Set<AdaptiveFieldError>
): LoopBudgetConfig | undefined {
  const costUsd = optionalNumber(draft.finalCheckCostUsd)
  const activeMinutes = optionalNumber(draft.finalCheckMinutes)
  const maxResets = optionalNumber(draft.maxResets)
  const maxConcurrency = optionalNumber(draft.maxConcurrency)
  const {
    finalChecks: _finalChecks,
    maxResets: _maxResets,
    maxConcurrency: _maxConcurrency,
    ...kept
  } = stored ?? {}
  const budget: LoopBudgetConfig = {
    ...kept,
    ...(maxResets === undefined ? {} : { maxResets }),
    ...(maxConcurrency === undefined ? {} : { maxConcurrency }),
    ...(costUsd === undefined && activeMinutes === undefined
      ? {}
      : {
          finalChecks: {
            ...(costUsd === undefined ? {} : { costUsd }),
            ...(activeMinutes === undefined ? {} : { activeMinutes })
          }
        })
  }
  const issues = LoopBudgetConfigSchema.safeParse(budget).error?.issues ?? []
  addFieldErrors(issues, errors)
  return Object.keys(budget).length > 0 && issues.length === 0 ? budget : undefined
}

/** Lays the form over the stored goal, so anything the form can't show is kept as it is. */
export function adaptiveConfigFromDraft(
  draft: AdaptiveDraft,
  { isQueue, stored }: { isQueue: boolean; stored: StoredGoal }
): AdaptiveBuild {
  const errors = new Set<AdaptiveFieldError>()
  const taken = new Set([
    OBJECTIVE_METRIC_ID,
    ...storedSignals(stored).map(({ id }) => id),
    ...tradeoffMetrics(stored.adaptive?.objective).map(({ id }) => id),
    ...(stored.adaptive?.constraints ?? []).map(({ id }) => id)
  ])
  const objective = objectiveFrom(draft, stored, taken, errors)
  const constraints = constraintsFrom(draft, stored, taken)
  const adaptive: AdaptiveLoopConfig = {
    version: ADAPTIVE_LOOP_VERSION,
    evidenceScope:
      canProveQueueItems(draft) &&
      (isQueue ? draft.eachQueueItem : stored.adaptive?.evidenceScope === 'queue-item')
        ? 'queue-item'
        : 'loop',
    objective,
    ...(constraints.length > 0 ? { constraints } : {}),
    ...(draft.rubricAssessor === '' ? {} : { assessor: draft.rubricAssessor })
  }
  const budget = budgetFrom(draft, stored.budget, errors)
  const kept = checkpointsFrom(
    draft,
    stored.checkpoints,
    draft.goal === 'improve' && draft.tradeoffs.length > 0
  )
  if ('errors' in kept) {
    kept.errors.forEach((error) => errors.add(error))
  }
  const agentPlan = agentPlanFrom(draft.agents, stored.agents)
  const issues = AdaptiveLoopConfigSchema.safeParse(adaptive).error?.issues ?? []
  addFieldErrors(issues, errors)
  if (issues.length > 0 && errors.size === 0) {
    // only a test report with no command to print it is reported on a rubric's artifacts
    errors.add(issues.every(({ path }) => path.at(-1) === 'artifacts') ? 'rubricChecks' : 'goal')
  }
  if ('errors' in agentPlan) {
    agentPlan.errors.forEach((error) => errors.add(error))
  }
  const raced = raceConfigFrom(draft.race, stored.race)
  if ('errors' in raced) {
    raced.errors.forEach((error) => errors.add(error))
  }
  return errors.size > 0
    ? { errors }
    : {
        adaptive,
        ...(budget ? { budget } : {}),
        ...('checkpoints' in kept && kept.checkpoints ? { checkpoints: kept.checkpoints } : {}),
        ...(draft.asksBeforeReset ? { resetApproval: stored.resetApproval ?? 'ask' } : {}),
        ...('plan' in agentPlan && agentPlan.plan ? { agents: agentPlan.plan } : {}),
        ...('race' in raced && raced.race ? { race: raced.race } : {})
      }
}
