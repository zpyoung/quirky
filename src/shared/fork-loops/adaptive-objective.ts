import { z } from 'zod'
import { structuralValuesEqualIgnoringUndefined } from '../structural-value-equality'
import { LoopRubricSchema, type LoopRubric } from './loop-rubric'

export const ADAPTIVE_LOOP_VERSION = 1
/** The id observations of an Improve or Maintain metric are filed under; no signal may take it. */
export const OBJECTIVE_METRIC_ID = 'metric'
/** The id an Improve goal's version comparisons are filed under. */
export const OBJECTIVE_COMPARISON_ID = 'comparison'
export const DEFAULT_CONFIRM_READINGS = 2
/** The SDK compares 16 metrics, and the goal's own is one of them. */
export const TRADEOFF_METRIC_LIMIT = 15

const EvidenceIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/)
const LabelSchema = z.string().min(1).max(200)
const TimeoutSecondsSchema = z.number().int().min(1).max(600)

const CommandProbeFields = {
  command: z.string().min(1),
  timeoutSeconds: TimeoutSecondsSchema
}

/**
 * A command whose last output line is the reading: a bare number, or a JSON object when `field`
 * names the dotted path of the number.
 */
const MetricProbeFields = {
  ...CommandProbeFields,
  field: z.string().min(1).optional(),
  unit: z.string().min(1).max(40)
}

const CommandProbeSchema = z.object({ kind: z.literal('command'), ...CommandProbeFields }).strict()

function boundsAreOrdered(bounds: { min?: number; max?: number }): boolean {
  return (
    (bounds.min !== undefined || bounds.max !== undefined) &&
    (bounds.min ?? -Infinity) <= (bounds.max ?? Infinity)
  )
}

const BOUNDS_MESSAGE = 'Bounds need a min, a max or both, with min not above max'

export const MetricBoundsSchema = z
  .object({ min: z.number().optional(), max: z.number().optional() })
  .strict()
  .refine(boundsAreOrdered, { message: BOUNDS_MESSAGE })
export type MetricBounds = z.infer<typeof MetricBoundsSchema>

export const AcceptanceSignalSchema = z
  .object({
    id: EvidenceIdSchema,
    label: LabelSchema.optional(),
    required: z.boolean(),
    /** `on-claim` waits for the worker's LOOP_DONE; the claim only asks for the check. */
    runWhen: z.enum(['every-iteration', 'on-claim']),
    probe: z.discriminatedUnion('kind', [
      CommandProbeSchema,
      z.object({ kind: z.literal('evaluator'), condition: z.string().min(1) }).strict(),
      z.object({ kind: z.literal('rubric'), rubric: LoopRubricSchema }).strict()
    ]),
    requirementIds: z.array(z.string().min(1)).optional()
  })
  .strict()
export type AcceptanceSignal = z.infer<typeof AcceptanceSignalSchema>

/** Must hold on the same workspace state as the result it guards, whatever the objective says. */
export const HardConstraintSchema = z
  .object({
    id: EvidenceIdSchema,
    label: LabelSchema.optional(),
    probe: z.discriminatedUnion('kind', [
      CommandProbeSchema,
      z
        .object({ kind: z.literal('metric'), ...MetricProbeFields, bounds: MetricBoundsSchema })
        .strict()
    ])
  })
  .strict()
export type HardConstraint = z.infer<typeof HardConstraintSchema>

export const ObjectiveMetricSchema = z
  .object({
    label: LabelSchema.optional(),
    ...MetricProbeFields,
    /** Readings that must agree before the host believes a gain, a regression or a drift. */
    confirmReadings: z.number().int().min(1).max(10).optional()
  })
  .strict()
export type ObjectiveMetric = z.infer<typeof ObjectiveMetricSchema>

const ImproveDirectionSchema = z.enum(['increase', 'decrease'])
const MinimumChangeSchema = z.number().positive()

/** Another number a result is compared on. It never decides progress or the target. */
export const TradeoffMetricSchema = ObjectiveMetricSchema.extend({
  id: EvidenceIdSchema,
  direction: ImproveDirectionSchema,
  /** In the metric's unit; anything smaller is a tie. */
  minimumChange: MinimumChangeSchema,
  /** The worst value a result may have: a floor for `increase`, a ceiling for `decrease`. */
  limit: z.number().optional()
}).strict()
export type TradeoffMetric = z.infer<typeof TradeoffMetricSchema>

export const LoopTradeoffsSchema = z
  .object({
    metrics: z.array(TradeoffMetricSchema).min(1).max(TRADEOFF_METRIC_LIMIT),
    /** Metric ids, most important first. It lets the loop pick a result without asking. */
    order: z.array(EvidenceIdSchema).min(1).optional()
  })
  .strict()
export type LoopTradeoffs = z.infer<typeof LoopTradeoffsSchema>

/** The approved requirements a Complete objective must prove, copied from the store that owns them. */
export const RequirementSnapshotSchema = z
  .object({
    version: z.literal(1),
    objectiveId: z.string().min(1),
    revision: z.number().int().min(1),
    /** `digest` identifies the approved text, so a revision only invalidates what it reworded. */
    required: z
      .array(z.object({ id: z.string().min(1), digest: z.string().min(1) }).strict())
      .min(1)
  })
  .strict()
export type RequirementSnapshot = z.infer<typeof RequirementSnapshotSchema>

const CompleteObjectiveSchema = z
  .object({
    kind: z.literal('complete'),
    signals: z.array(AcceptanceSignalSchema).min(1),
    requirements: RequirementSnapshotSchema.optional()
  })
  .strict()
export type CompleteObjective = z.infer<typeof CompleteObjectiveSchema>

const ImproveObjectiveSchema = z
  .object({
    kind: z.literal('improve'),
    metric: ObjectiveMetricSchema,
    direction: ImproveDirectionSchema,
    /** In the metric's unit; anything smaller is noise, not progress. */
    minimumChange: MinimumChangeSchema,
    target: z.number().optional(),
    tradeoffs: LoopTradeoffsSchema.optional(),
    /** Compares two versions the metric can't tell apart. It never decides a target or a constraint. */
    comparison: LoopRubricSchema.refine(({ pairwise }) => pairwise, {
      path: ['pairwise'],
      message: 'A comparison needs pairwise judging'
    }).optional()
  })
  .strict()
export type ImproveObjective = z.infer<typeof ImproveObjectiveSchema>

const MaintainObjectiveSchema = z
  .object({
    kind: z.literal('maintain'),
    metric: ObjectiveMetricSchema,
    healthy: MetricBoundsSchema,
    sampleEveryMinutes: z.number().int().min(1),
    recovery: z
      .object({
        consecutiveSamples: z.number().int().min(1).max(100),
        /** Tighter than `healthy` to stop a loop flapping at the edge; absent means `healthy`. */
        bounds: MetricBoundsSchema.optional()
      })
      .strict()
  })
  .strict()
export type MaintainObjective = z.infer<typeof MaintainObjectiveSchema>

export const LoopObjectiveSchema = z.discriminatedUnion('kind', [
  CompleteObjectiveSchema,
  ImproveObjectiveSchema,
  MaintainObjectiveSchema
])
export type LoopObjective = z.infer<typeof LoopObjectiveSchema>

function ownMetric({ metric, direction, minimumChange }: ImproveObjective): TradeoffMetric {
  return { ...metric, id: OBJECTIVE_METRIC_ID, direction, minimumChange }
}

/** Every number the results of a goal are compared on, its own first; none without trade-offs. */
export function comparedMetrics(objective: LoopObjective | undefined): TradeoffMetric[] {
  return objective?.kind === 'improve' && objective.tradeoffs
    ? [ownMetric(objective), ...objective.tradeoffs.metrics]
    : []
}

/**
 * What the results of a race are compared on. A Complete goal gives one number per required signal,
 * 1 for a pass, so a result that fixes two signals and breaks a third is a trade-off. Empty for a
 * goal whose results can't be compared from their files alone.
 */
export function raceMetrics(objective: LoopObjective): TradeoffMetric[] {
  if (objective.kind === 'improve') {
    return [ownMetric(objective), ...tradeoffMetrics(objective)]
  }
  const required =
    objective.kind === 'complete' ? objective.signals.filter((signal) => signal.required) : []
  const metrics = required.flatMap(({ id, label, probe }): TradeoffMetric[] =>
    probe.kind === 'command'
      ? [
          {
            id,
            ...(label === undefined ? {} : { label }),
            command: probe.command,
            timeoutSeconds: probe.timeoutSeconds,
            unit: 'pass',
            direction: 'increase',
            minimumChange: 1,
            confirmReadings: 1
          }
        ]
      : []
  )
  return metrics.length === required.length ? metrics : []
}

export function tradeoffMetrics(objective: LoopObjective | undefined): TradeoffMetric[] {
  return objective?.kind === 'improve' ? (objective.tradeoffs?.metrics ?? []) : []
}

type AdaptiveLoopSettings = { objective: LoopObjective; constraints?: HardConstraint[] }
type SchemaIssue = { path: (string | number)[]; message: string }

function requirementIssues(objective: CompleteObjective): SchemaIssue[] {
  const issues: SchemaIssue[] = []
  const known = new Set((objective.requirements?.required ?? []).map(({ id }) => id))
  if (known.size !== (objective.requirements?.required.length ?? 0)) {
    issues.push({
      path: ['objective', 'requirements', 'required'],
      message: 'Requirement ids must be unique'
    })
  }
  const proven = new Set<string>()
  objective.signals.forEach((signal, index) => {
    for (const id of signal.requirementIds ?? []) {
      if (!known.has(id)) {
        issues.push({
          path: ['objective', 'signals', index, 'requirementIds'],
          message: `Requirement ${id} is not in the approved snapshot`
        })
      }
      if (signal.required) {
        proven.add(id)
      }
    }
  })
  for (const id of known) {
    if (!proven.has(id)) {
      issues.push({
        path: ['objective', 'signals'],
        message: `Requirement ${id} has no required acceptance signal`
      })
    }
  }
  return issues
}

function tradeoffIssues(
  objective: LoopObjective,
  evidenceScope: 'loop' | 'queue-item'
): SchemaIssue[] {
  if (objective.kind !== 'improve' || !objective.tradeoffs) {
    return []
  }
  const issues: SchemaIssue[] = []
  const { metrics, order = [] } = objective.tradeoffs
  const known = new Set([OBJECTIVE_METRIC_ID, ...metrics.map(({ id }) => id)])
  if (new Set(order).size !== order.length || order.some((id) => !known.has(id))) {
    issues.push({
      path: ['objective', 'tradeoffs', 'order'],
      message: 'The order must name each metric at most once, by its id'
    })
  }
  // a later item builds on an earlier one, so going back to that one's result would undo it
  if (evidenceScope === 'queue-item') {
    issues.push({
      path: ['objective', 'tradeoffs'],
      message: "Trade-offs compare whole results, so they can't be scoped to one queue item"
    })
  }
  return issues
}

function readsTestReport({ artifacts }: LoopRubric): boolean {
  return artifacts.some(({ kind }) => kind === 'test-report')
}

/** A test report is what the host saw when it ran a command, so there has to be one. */
function checkOutputIssues({ objective, constraints }: AdaptiveLoopSettings): SchemaIssue[] {
  if (constraints?.length) {
    return []
  }
  if (objective.kind === 'improve') {
    return objective.comparison && readsTestReport(objective.comparison)
      ? [
          {
            path: ['objective', 'comparison', 'artifacts'],
            message: 'A test report needs a constraint to take its output from'
          }
        ]
      : []
  }
  if (
    objective.kind !== 'complete' ||
    objective.signals.some(({ probe }) => probe.kind === 'command')
  ) {
    return []
  }
  return objective.signals.flatMap(({ probe }, index) =>
    probe.kind === 'rubric' && readsTestReport(probe.rubric)
      ? [
          {
            path: ['objective', 'signals', index, 'probe', 'rubric', 'artifacts'],
            message: 'A test report needs a command signal or a constraint to take its output from'
          }
        ]
      : []
  )
}

/**
 * Opts a loop into an objective the host verifies. `evidenceScope` says what evidence proves: the
 * whole loop, or only the queue item in flight, which then stays in flight until it is proven.
 */
export const AdaptiveLoopConfigSchema = z
  .object({
    version: z.literal(ADAPTIVE_LOOP_VERSION),
    evidenceScope: z.enum(['loop', 'queue-item']),
    objective: LoopObjectiveSchema,
    constraints: z.array(HardConstraintSchema).optional(),
    /**
     * The separate judge a rubric runs on, chosen explicitly. Absent, the loop agent's own judge
     * decides, which fails closed when that judge cannot run without tools.
     */
    assessor: z.enum(['claude', 'codex']).optional()
  })
  .strict()
  .superRefine((config, ctx) => {
    const { objective } = config
    const report = ({ path, message }: SchemaIssue): void => {
      ctx.addIssue({ code: 'custom', path, message })
    }
    const ids = [
      OBJECTIVE_METRIC_ID,
      ...(objective.kind === 'improve' && objective.comparison ? [OBJECTIVE_COMPARISON_ID] : []),
      ...(objective.kind === 'complete' ? objective.signals : []).map(({ id }) => id),
      ...tradeoffMetrics(objective).map(({ id }) => id),
      ...(config.constraints ?? []).map(({ id }) => id)
    ]
    if (new Set(ids).size !== ids.length) {
      report({ path: ['objective'], message: 'Signal and constraint ids must be unique' })
    }
    const neverFinishes =
      objective.kind === 'maintain' ||
      (objective.kind === 'improve' && objective.target === undefined)
    if (neverFinishes && config.evidenceScope === 'queue-item') {
      report({
        path: ['evidenceScope'],
        message: 'Only an objective that can finish can be scoped to one queue item'
      })
    }
    if (objective.kind === 'complete') {
      if (!objective.signals.some((signal) => signal.required)) {
        report({
          path: ['objective', 'signals'],
          message: 'A Complete objective needs a required signal'
        })
      }
      requirementIssues(objective).forEach(report)
    }
    tradeoffIssues(objective, config.evidenceScope).forEach(report)
    checkOutputIssues(config).forEach(report)
  })
export type AdaptiveLoopConfig = z.infer<typeof AdaptiveLoopConfigSchema>

/**
 * The host's numbering of a loop's objective. `since` gives, per signal, constraint or metric id,
 * the revision its current definition took effect; older observations of it prove nothing.
 */
export const ObjectiveRevisionSchema = z
  .object({
    revision: z.number().int().min(1),
    since: z.record(z.string(), z.number().int().min(1))
  })
  .strict()
export type ObjectiveRevision = z.infer<typeof ObjectiveRevisionSchema>

function evidenceDefinitions(config: AdaptiveLoopConfig): Map<string, unknown> {
  const { objective, evidenceScope } = config
  const constraints = (config.constraints ?? []).map(({ label: _label, ...rule }) => rule)
  const definitions = new Map<string, unknown>(
    constraints.map((rule) => [rule.id, { evidenceScope, rule }])
  )
  if (objective.kind === 'complete') {
    const commands = objective.signals.flatMap(({ id, probe }) =>
      probe.kind === 'command' ? [{ id, probe }] : []
    )
    const digests = new Map(objective.requirements?.required.map(({ id, digest }) => [id, digest]))
    for (const { label: _label, ...signal } of objective.signals) {
      const requirements = (signal.requirementIds ?? []).map((id) => digests.get(id))
      definitions.set(signal.id, {
        evidenceScope,
        signal,
        requirements,
        // a judgment respects the constraints and reads what the commands printed
        ...(signal.probe.kind === 'rubric' ? { constraints, commands } : {})
      })
    }
    return definitions
  }
  const { label: _label, ...metric } = objective.metric
  const { comparison, tradeoffs, ...measured } =
    objective.kind === 'improve'
      ? objective
      : { ...objective, comparison: undefined, tradeoffs: undefined }
  // how a reading is judged stays out, so a new limit or direction applies to stored readings
  for (const { id, command, field, unit, timeoutSeconds } of tradeoffs?.metrics ?? []) {
    definitions.set(id, {
      evidenceScope,
      measured: { id, command, field, unit, timeoutSeconds }
    })
  }
  if (comparison) {
    // which versions meet depends on the metric and the constraints, and both are shown their output
    definitions.set(OBJECTIVE_COMPARISON_ID, {
      evidenceScope,
      objective: { ...measured, comparison, metric },
      constraints
    })
  }
  definitions.set(OBJECTIVE_METRIC_ID, {
    evidenceScope,
    objective: { ...measured, metric },
    // a Maintain sample is healthy only if its constraints held, so new constraints restart the watch
    ...(objective.kind === 'maintain' ? { constraints } : {})
  })
  return definitions
}

/** The rubrics that take their requirements from the loop's prompt. */
function promptJudges({ objective }: AdaptiveLoopConfig): string[] {
  if (objective.kind === 'complete') {
    return objective.signals.flatMap(({ id, probe }) =>
      probe.kind === 'rubric' && probe.rubric.requirements === undefined ? [id] : []
    )
  }
  return objective.kind === 'improve' &&
    objective.comparison &&
    objective.comparison.requirements === undefined
    ? [OBJECTIVE_COMPARISON_ID]
    : []
}

/**
 * The revision after `next` replaces `current`; an unchanged objective keeps its revision. A new
 * prompt voids the evidence of a rubric that takes its requirements from it.
 */
export function reviseObjective(
  current: { adaptive: AdaptiveLoopConfig; objective: ObjectiveRevision } | null,
  next: AdaptiveLoopConfig,
  lastRevision: number,
  promptChanged = false
): ObjectiveRevision {
  const voided = new Set(promptChanged ? promptJudges(next) : [])
  if (
    current &&
    voided.size === 0 &&
    structuralValuesEqualIgnoringUndefined(current.adaptive, next)
  ) {
    return current.objective
  }
  const revision = lastRevision + 1
  const previous = current ? evidenceDefinitions(current.adaptive) : new Map<string, unknown>()
  const since: Record<string, number> = {}
  for (const [id, definition] of evidenceDefinitions(next)) {
    const unchanged =
      !voided.has(id) &&
      previous.has(id) &&
      structuralValuesEqualIgnoringUndefined(previous.get(id), definition)
    since[id] = unchanged ? (current?.objective.since[id] ?? revision) : revision
  }
  return { revision, since }
}
