import type {
  AdaptiveLoopConfig,
  LoopObjective
} from '../../../../shared/fork-loops/adaptive-objective'
import {
  AdaptiveLoopConfigSchema,
  tradeoffMetrics
} from '../../../../shared/fork-loops/adaptive-objective'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import {
  agentPlanDraftFrom,
  createAgentPlanDraft,
  type AgentPlanDraft,
  type AgentPlanFieldError
} from './agent-plan-draft'
import { createRaceDraft, raceDraftFrom, type RaceDraft, type RaceFieldError } from './race-draft'
import { recoveryDraftFrom, type RecoveryChoice } from './recovery-choice'
import { rubricDraftOf, type RubricDraft } from './rubric-draft'

export type AdaptiveGoalKind = LoopObjective['kind']

/** One more number to compare results on; `key` is its id once it was saved. */
export type TradeoffDraft = {
  key: string
  name: string
  command: string
  unit: string
  better: 'higher' | 'lower'
  minimumChange: string
  limit: string
}

export type AdaptiveDraft = {
  enabled: boolean
  goal: AdaptiveGoalKind
  /** Only offered for a queue, where a goal can be proven one item at a time. */
  eachQueueItem: boolean
  /** One command per line. */
  checks: string
  checksOnClaim: boolean
  /** A Standard loop's done check, whole, since `checks` can't hold its timeout or a script. */
  carriedCheck: LoopConfig['done']['check'] | null
  judgedCondition: string
  rubric: RubricDraft
  /** The separate judge selected for a rubric; empty when none was chosen. */
  rubricAssessor: '' | 'claude' | 'codex'
  metricCommand: string
  metricUnit: string
  metricField: string
  confirmReadings: string
  better: 'higher' | 'lower'
  minimumChange: string
  target: string
  tradeoffs: TradeoffDraft[]
  /** Keys of the numbers that pick a result, most important first; null asks the person. */
  resultOrder: string[] | null
  /** Files saved with each result, one per line. */
  keepOutputs: string
  /** Null for a policy that only a newer Quirky can show, which is left as it is. */
  recovery: RecoveryChoice | null
  worseIterations: string
  asksBeforeReset: boolean
  maxResets: string
  maxConcurrency: string
  healthyMin: string
  healthyMax: string
  sampleEveryMinutes: string
  recoverySamples: string
  /** One command per line. */
  constraints: string
  finalCheckCostUsd: string
  finalCheckMinutes: string
  /** Null for a plan that only a newer Quirky can show, which is left as it is. */
  agents: AgentPlanDraft | null
  race: RaceDraft
}

export type AdaptiveFieldError =
  | AgentPlanFieldError
  | 'checks'
  | 'metricCommand'
  | 'metricUnit'
  | 'confirmReadings'
  | 'minimumChange'
  | 'target'
  | 'tradeoffs'
  | 'keepOutputs'
  | 'worseIterations'
  | 'maxResets'
  | 'maxConcurrency'
  | 'healthy'
  | 'sampleEveryMinutes'
  | 'recoverySamples'
  | 'rubric'
  | 'rubricChecks'
  | 'rubricPath'
  | 'rubricTooLarge'
  | 'finalCheckCostUsd'
  | 'finalCheckMinutes'
  | 'goal'
  | RaceFieldError

export function createAdaptiveDraft(): AdaptiveDraft {
  return {
    enabled: false,
    goal: 'complete',
    eachQueueItem: true,
    checks: '',
    checksOnClaim: false,
    carriedCheck: null,
    judgedCondition: '',
    rubric: { kind: 'none' },
    rubricAssessor: '',
    metricCommand: '',
    metricUnit: '',
    metricField: '',
    confirmReadings: '',
    better: 'lower',
    minimumChange: '',
    target: '',
    tradeoffs: [],
    resultOrder: null,
    ...recoveryDraftFrom(undefined),
    asksBeforeReset: false,
    maxResets: '',
    maxConcurrency: '',
    healthyMin: '',
    healthyMax: '',
    sampleEveryMinutes: '60',
    recoverySamples: '1',
    constraints: '',
    finalCheckCostUsd: '',
    finalCheckMinutes: '',
    agents: createAgentPlanDraft(),
    race: createRaceDraft()
  }
}

export function draftLines(text: string): string[] {
  return [
    ...new Set(
      text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
    )
  ]
}

/** The commands a one-per-line field can hold. A longer script can only be kept as it is. */
function lineCommands(entries: readonly { probe: { kind: string; command?: string } }[]): string[] {
  return entries.flatMap(({ probe }) =>
    probe.kind === 'command' && probe.command !== undefined && isLineCommand(probe.command)
      ? [probe.command]
      : []
  )
}

export function isLineCommand(command: string): boolean {
  return command !== '' && command === command.trim() && !command.includes('\n')
}

/** Reads a goal this version can edit; null when a newer Quirky wrote something it doesn't know. */
export function readableGoal(adaptive: LoopConfig['adaptive']): AdaptiveLoopConfig | null {
  const parsed = AdaptiveLoopConfigSchema.safeParse(adaptive)
  return parsed.success ? parsed.data : null
}

function tradeoffDraftsOf(objective: LoopObjective): TradeoffDraft[] {
  return tradeoffMetrics(objective).map(
    ({ id, label, command, unit, direction, minimumChange, limit }) => ({
      key: id,
      name: label ?? '',
      command,
      unit,
      better: direction === 'increase' ? 'higher' : 'lower',
      minimumChange: String(minimumChange),
      limit: limit === undefined ? '' : String(limit)
    })
  )
}

function text(value: number | undefined): string {
  return value === undefined ? '' : String(value)
}

export function adaptiveDraftFrom(
  adaptive: AdaptiveLoopConfig | null,
  {
    budget,
    checkpoints,
    agents,
    race,
    resetApproval
  }: Pick<LoopConfig, 'budget' | 'checkpoints' | 'agents' | 'race' | 'resetApproval'>
): AdaptiveDraft {
  const draft: AdaptiveDraft = {
    ...createAdaptiveDraft(),
    ...recoveryDraftFrom(checkpoints),
    asksBeforeReset: resetApproval !== undefined,
    maxResets: text(budget?.maxResets),
    maxConcurrency: text(budget?.maxConcurrency),
    finalCheckCostUsd: text(budget?.finalChecks?.costUsd),
    finalCheckMinutes: text(budget?.finalChecks?.activeMinutes),
    agents: agentPlanDraftFrom(agents),
    race: raceDraftFrom(race)
  }
  if (!adaptive) {
    return draft
  }
  const { objective, constraints = [], evidenceScope } = adaptive
  const shared: AdaptiveDraft = {
    ...draft,
    rubricAssessor: adaptive.assessor ?? '',
    enabled: true,
    goal: objective.kind,
    eachQueueItem: evidenceScope === 'queue-item',
    constraints: [...new Set(lineCommands(constraints))].join('\n')
  }
  if (objective.kind === 'complete') {
    const { signals } = objective
    const commands = signals.filter(({ probe }) => probe.kind === 'command')
    const rubric = signals.flatMap(({ probe }) => (probe.kind === 'rubric' ? [probe.rubric] : []))
    const judged = signals.flatMap(({ probe }) =>
      probe.kind === 'evaluator' ? [probe.condition] : []
    )
    return {
      ...shared,
      checks: [...new Set(lineCommands(commands))].join('\n'),
      checksOnClaim: commands.length > 0 && commands.every(({ runWhen }) => runWhen === 'on-claim'),
      judgedCondition: judged[0] ?? '',
      rubric: rubricDraftOf(rubric[0])
    }
  }
  const { metric } = objective
  const measured: AdaptiveDraft = {
    ...shared,
    metricCommand: metric.command,
    metricUnit: metric.unit,
    metricField: metric.field ?? '',
    confirmReadings: text(metric.confirmReadings)
  }
  return objective.kind === 'improve'
    ? {
        ...measured,
        better: objective.direction === 'increase' ? 'higher' : 'lower',
        minimumChange: text(objective.minimumChange),
        target: text(objective.target),
        tradeoffs: tradeoffDraftsOf(objective),
        resultOrder: objective.tradeoffs?.order ?? null,
        rubric: rubricDraftOf(objective.comparison)
      }
    : {
        ...measured,
        healthyMin: text(objective.healthy.min),
        healthyMax: text(objective.healthy.max),
        sampleEveryMinutes: text(objective.sampleEveryMinutes),
        recoverySamples: text(objective.recovery.consecutiveSamples)
      }
}

/** Neither a goal that never finishes nor one that compares whole results is about one queue item. */
export function canProveQueueItems(draft: AdaptiveDraft): boolean {
  return (
    draft.goal === 'complete' ||
    (draft.goal === 'improve' && draft.target.trim() !== '' && draft.tradeoffs.length === 0)
  )
}

const DEFAULT_CHECK_TIMEOUT_SECONDS = 300
const MAX_CHECK_TIMEOUT_SECONDS = 600

/** Whether the draft holds a carried check that its one-per-line field can't show. */
export function carriesScript({ carriedCheck }: AdaptiveDraft): boolean {
  return Boolean(carriedCheck && !isLineCommand(carriedCheck.command))
}

/** Carries a Standard loop's done check over as a required check, so turning Adaptive on keeps it. */
export function enableAdaptiveDraft(
  draft: AdaptiveDraft,
  done: {
    checkCommand: string
    checkTimeoutSeconds: string
    checkRunWhen: 'every-iteration' | 'on-claim'
    evaluatorCondition: string
  }
): AdaptiveDraft {
  const command = done.checkCommand.trim()
  const timeout = Number(done.checkTimeoutSeconds)
  const hasTimeout =
    Number.isInteger(timeout) && timeout >= 1 && timeout <= MAX_CHECK_TIMEOUT_SECONDS
  const takesCheck = command !== '' && draft.checks.trim() === ''
  return {
    ...draft,
    enabled: true,
    carriedCheck:
      command === ''
        ? null
        : {
            command,
            timeoutSeconds: hasTimeout ? timeout : DEFAULT_CHECK_TIMEOUT_SECONDS,
            runWhen: done.checkRunWhen
          },
    checks: takesCheck && isLineCommand(command) ? command : draft.checks,
    checksOnClaim: takesCheck ? done.checkRunWhen === 'on-claim' : draft.checksOnClaim,
    judgedCondition:
      draft.judgedCondition.trim() === '' ? done.evaluatorCondition.trim() : draft.judgedCondition
  }
}
