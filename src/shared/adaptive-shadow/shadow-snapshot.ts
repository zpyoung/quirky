import { z } from 'zod'
import {
  isTrajectoryUnknown,
  readTrajectoryEvent,
  TRAJECTORY_REFERENCE_LIMIT,
  type Known,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { LoopAttemptFinding } from '../fork-loops/loop-attempt-signals'
import { structuralValuesEqual } from '../structural-value-equality'
import { SHADOW_ACTIONS } from './shadow-actions'

export const SHADOW_SNAPSHOT_VERSION = 1
export const SHADOW_EVENT_LIMIT = 10_000
const FINDING_ATTEMPT_LIMIT = 256
const ENTRY_LIMIT = 32

// The trajectory contract's identifier: no spaces or slashes, so text and paths don't fit.
const TokenSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const CodeSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const CountSchema = z.number().int().nonnegative()
const TimeSchema = z.iso.datetime()
const ActionSchema = z.enum(SHADOW_ACTIONS)
const UnknownSchema = z.strictObject({ unknown: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/) })

function known<T extends z.ZodType>(schema: T) {
  return z.union([UnknownSchema, schema])
}

/** Checks the length first, so a huge list is refused without reading it. */
function listOf<T extends z.ZodType>(schema: T, limit: number) {
  return z.preprocess(
    (value) => (Array.isArray(value) && value.length > limit ? null : value),
    z.array(schema)
  )
}

function recorded<T extends z.ZodType>(value: T) {
  return known(z.strictObject({ position: CountSchema, value }))
}

const EventIdsSchema = listOf(TokenSchema, TRAJECTORY_REFERENCE_LIMIT)
const CodesSchema = listOf(CodeSchema, TRAJECTORY_REFERENCE_LIMIT)
const IterationSchema = z.strictObject({ n: CountSchema, attempt: CountSchema })

const CostSchema = z.strictObject({
  tokens: known(CountSchema),
  /** Millionths of the currency. */
  money: known(z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), micros: CountSchema }))
})
export type ShadowCost = z.infer<typeof CostSchema>

/** The shape of `LoopAttemptFinding`, so a loop's findings can be passed as they are. */
const AttemptFindingSchema = z.strictObject({
  version: z.literal(1),
  signal: z.enum([
    'stagnation',
    'alternation',
    'diminishing-returns',
    'regression',
    'fixation',
    'objective-drift'
  ]),
  scope: z.strictObject({
    objectiveRevision: TokenSchema.nullable(),
    queueItemId: TokenSchema.nullable(),
    measureDefinition: TokenSchema.nullable()
  }),
  confidence: z.enum(['high', 'medium', 'low']),
  evidence: z.strictObject({
    basis: CodeSchema,
    attempts: listOf(IterationSchema, FINDING_ATTEMPT_LIMIT),
    reference: z.number().nullable(),
    latest: z.number().nullable()
  }),
  minimumWindow: CountSchema,
  missingEvidence: CodesSchema,
  clearedBy: CodesSchema,
  olderAttemptsDropped: CountSchema
})
export type ShadowSignal = LoopAttemptFinding['signal']
export type ShadowConfidence = LoopAttemptFinding['confidence']

const BudgetSchema = z.strictObject({
  currency: known(z.string().regex(/^[A-Z]{3}$/)),
  /** `null` is no limit. Zero or less is used up. */
  remaining: z.strictObject({
    costMicros: known(z.number().int().nullable()),
    tokens: known(z.number().int().nullable()),
    activeMs: known(z.number().int().nullable()),
    iterations: known(z.number().int().nullable()),
    resets: known(z.number().int().nullable())
  })
})

const CapabilitySchema = z.strictObject({
  supported: known(z.boolean()),
  /** Reasons the host wouldn't allow the action now, such as a protected path. */
  vetoes: CodesSchema,
  estimate: known(CostSchema)
})
// Not a record: Zod drops a `__proto__` key from one instead of refusing it.
const CapabilitiesSchema = z
  .strictObject({
    continue: CapabilitySchema,
    wait: CapabilitySchema,
    change_approach: CapabilitySchema,
    independent_review: CapabilitySchema,
    fresh_context: CapabilitySchema,
    checkpoint_recovery: CapabilitySchema,
    escalate: CapabilitySchema
  })
  .partial()

const CheckpointSchema = z.strictObject({
  id: TokenSchema,
  objectiveRevision: TokenSchema.nullable(),
  verified: known(z.boolean()),
  events: EventIdsSchema
})

const WaitSchema = z.strictObject({
  id: TokenSchema,
  kind: CodeSchema,
  /** `null` when nothing but the awaited signal ends it. */
  until: known(TimeSchema.nullable()),
  events: EventIdsSchema
})

const SteeringSchema = z.strictObject({
  id: TokenSchema,
  kind: z.enum(['steer', 'pause', 'stop']),
  events: EventIdsSchema
})

const RetrievalCardSchema = z.strictObject({
  id: TokenSchema,
  project: TokenSchema,
  sources: EventIdsSchema,
  attempt: z.strictObject({
    host: TokenSchema,
    session: TokenSchema,
    run: TokenSchema,
    attempt: TokenSchema
  }),
  /** Validation, holdout and unrecorded runs have no value here, so they are refused. */
  partition: z.enum(['development', 'live']),
  action: known(ActionSchema),
  applicability: z.enum(['applicable', 'partial', 'not_applicable', 'unknown']),
  coverage: z.enum(['complete', 'partial', 'unknown']),
  /** Independently verified recoveries, out of `trials`. */
  successes: known(CountSchema),
  trials: known(CountSchema),
  contradicting: EventIdsSchema
})
export type ShadowRetrievalCard = z.infer<typeof RetrievalCardSchema>

const RetrievalSchema = z.union([
  z.strictObject({ status: z.literal('no_recommendation'), reason: CodeSchema }),
  z.strictObject({ status: z.literal('cards'), cards: listOf(RetrievalCardSchema, ENTRY_LIMIT) })
])

const RetentionSchema = z.strictObject({
  id: TokenSchema,
  version: CountSchema,
  suggestion: z.enum(['keep_reference', 'summarize', 'defer_eviction', 'fresh_handoff', 'none']),
  projected: known(CostSchema),
  events: EventIdsSchema
})

const GuidanceSchema = z.strictObject({
  id: TokenSchema,
  objectiveRevision: TokenSchema.nullable(),
  attempt: TokenSchema,
  signal: AttemptFindingSchema.shape.signal,
  ruleVersion: TokenSchema,
  evidenceRevision: TokenSchema,
  delivered: known(z.boolean()),
  suppressed: CodesSchema
})

const INPUT_SCHEMAS = {
  objective: recorded(z.strictObject({ revision: TokenSchema.nullable() })),
  findings: recorded(
    listOf(z.strictObject({ finding: AttemptFindingSchema, events: EventIdsSchema }), ENTRY_LIMIT)
  ),
  budget: recorded(BudgetSchema),
  capabilities: recorded(CapabilitiesSchema),
  /** The best checkpoint that could be restored, or `null` for none. */
  checkpoint: recorded(CheckpointSchema.nullable()),
  cooldowns: recorded(
    listOf(z.strictObject({ action: ActionSchema, until: known(TimeSchema) }), ENTRY_LIMIT)
  ),
  /** Active ones only. */
  waits: recorded(listOf(WaitSchema, ENTRY_LIMIT)),
  /** Active ones only. */
  steering: recorded(listOf(SteeringSchema, ENTRY_LIMIT)),
  /** Events the recorder knows it missed. */
  losses: recorded(z.strictObject({ count: CountSchema })),
  retrieval: recorded(RetrievalSchema),
  retention: recorded(RetentionSchema),
  guidance: recorded(listOf(GuidanceSchema, ENTRY_LIMIT))
}
const InputsSchema = z.strictObject(INPUT_SCHEMAS)
export type ShadowInputs = z.infer<typeof InputsSchema>
export type ShadowInputName = keyof ShadowInputs
export const SHADOW_INPUT_NAMES = InputsSchema.keyof().options

const AsOfSchema = z.strictObject({
  /** The recorder's log. One order for events and inputs, whatever their providers number. */
  log: TokenSchema,
  position: CountSchema,
  /** UTC time on the execution host. */
  at: TimeSchema
})
export type ShadowAsOf = z.infer<typeof AsOfSchema>

const SubjectSchema = z.strictObject({
  project: TokenSchema,
  host: TokenSchema,
  run: TokenSchema,
  session: TokenSchema,
  attempt: TokenSchema,
  queueItem: TokenSchema.nullable(),
  /** The loop iteration being judged. `null` outside a loop. */
  iteration: IterationSchema.nullable()
})
export type ShadowSubject = z.infer<typeof SubjectSchema>

const SnapshotSchema = z.strictObject({
  version: z.literal(SHADOW_SNAPSHOT_VERSION),
  asOf: AsOfSchema,
  subject: SubjectSchema,
  prefix: z.strictObject({
    deliveries: listOf(
      z.strictObject({
        position: CountSchema,
        first: CountSchema.optional(),
        event: z.unknown()
      }),
      SHADOW_EVENT_LIMIT
    ),
    /** Older events left out to stay inside the limit. */
    omitted: known(CountSchema)
  }),
  inputs: InputsSchema
})

export type ShadowDelivery = {
  position: number
  /** Where the log first held this event ID, when an earlier delivery was left out. */
  first?: number
  event: TrajectoryEvent
}
/** `position` is when its content was learned. `first` is its place in the order of events. */
export type HeldDelivery = Required<ShadowDelivery>

export type ShadowSnapshot = Omit<z.infer<typeof SnapshotSchema>, 'prefix'> & {
  prefix: {
    /** One per event ID, oldest first. */
    deliveries: HeldDelivery[]
    omitted: Known<number>
    /** Events that arrived with two contents under one revision. The first is kept. */
    conflicts: number
  }
}

export type ShadowRefusal =
  | 'unsupported_version'
  | 'malformed_input'
  | 'too_large'
  | 'unreadable_event'
  | 'after_as_of'
  | 'foreign_scope'
  | 'unplaced_evidence'
  | 'own_attempt_retrieved'
  | 'withheld_reference'

export type ShadowSnapshotRead =
  | { status: 'read'; snapshot: ShadowSnapshot }
  /** `path` names a field of this schema, never a value. */
  | { status: 'refused'; reason: ShadowRefusal; path: string }

/** How an event was delivered can differ between deliveries of one fact. */
function factOf({ source: _source, observedAt: _at, provenance: _by, ...fact }: TrajectoryEvent) {
  return fact
}

/** Keeps the highest revision of each event, so a redelivery changes nothing. */
export function collapseDeliveries(deliveries: readonly ShadowDelivery[]): {
  deliveries: HeldDelivery[]
  /** One for each event that arrived with two contents under its highest revision. */
  conflicts: HeldDelivery[]
} {
  const held = new Map<string, HeldDelivery>()
  const conflicts = new Map<string, HeldDelivery>()
  for (const { position, event, first: reported = position } of [...deliveries].sort(byPosition)) {
    const current = held.get(event.id)
    const first = Math.min(reported, current?.first ?? reported)
    const delivery = { position, first, event }
    if (!current || event.revision > current.event.revision) {
      held.set(event.id, delivery)
      conflicts.delete(event.id)
    } else if (
      event.revision === current.event.revision &&
      !conflicts.has(event.id) &&
      !structuralValuesEqual(factOf(event), factOf(current.event))
    ) {
      conflicts.set(event.id, delivery)
    }
  }
  return { deliveries: [...held.values()].sort(byPosition), conflicts: [...conflicts.values()] }
}

function byPosition(left: ShadowDelivery, right: ShadowDelivery): number {
  return left.position - right.position
}

function hasWithheld(value: unknown, withheld: ReadonlySet<string>): boolean {
  if (typeof value === 'string') {
    return withheld.has(value)
  }
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).some((entry) => hasWithheld(entry, withheld))
  )
}

function citedEvents(inputs: ShadowInputs): { path: string; events: string[] }[] {
  const cited: { path: string; events: string[] }[] = []
  for (const name of ['findings', 'waits', 'steering'] as const) {
    const input = inputs[name]
    if (!isTrajectoryUnknown(input)) {
      cited.push(...input.value.map(({ events }) => ({ path: `inputs.${name}`, events })))
    }
  }
  for (const name of ['checkpoint', 'retention'] as const) {
    const input = inputs[name]
    if (!isTrajectoryUnknown(input) && input.value) {
      cited.push({ path: `inputs.${name}`, events: input.value.events })
    }
  }
  return cited
}

type Problem = { reason: ShadowRefusal; path: string }

function findingProblem({ inputs, subject }: ShadowSnapshot): Problem | null {
  const { findings } = inputs
  const cited = isTrajectoryUnknown(findings)
    ? []
    : findings.value.flatMap(({ finding }) => finding.evidence.attempts)
  const { iteration } = subject
  if (iteration === null) {
    return cited.length > 0 ? { reason: 'unplaced_evidence', path: 'inputs.findings' } : null
  }
  return cited.some(
    ({ n, attempt }) => n > iteration.n || (n === iteration.n && attempt > iteration.attempt)
  )
    ? { reason: 'after_as_of', path: 'inputs.findings' }
    : null
}

function inputProblem(snapshot: ShadowSnapshot): Problem | null {
  const { asOf, inputs, prefix, subject } = snapshot
  const late = SHADOW_INPUT_NAMES.find((name) => {
    const input = inputs[name]
    return !isTrajectoryUnknown(input) && input.position > asOf.position
  })
  if (late) {
    return { reason: 'after_as_of', path: `inputs.${late}` }
  }
  const { losses, retrieval } = inputs
  const cards =
    !isTrajectoryUnknown(retrieval) && retrieval.value.status === 'cards'
      ? retrieval.value.cards
      : []
  if (cards.some(({ project }) => project !== subject.project)) {
    return { reason: 'foreign_scope', path: 'inputs.retrieval' }
  }
  if (
    cards.some(
      ({ attempt }) =>
        attempt.host === subject.host &&
        attempt.run === subject.run &&
        attempt.attempt === subject.attempt
    )
  ) {
    return { reason: 'own_attempt_retrieved', path: 'inputs.retrieval' }
  }
  const mayBeMissing =
    prefix.omitted !== 0 || (!isTrajectoryUnknown(losses) && losses.value.count > 0)
  const held = new Set(prefix.deliveries.map(({ event }) => event.id))
  const unseen = mayBeMissing
    ? undefined
    : citedEvents(inputs).find(({ events }) => events.some((id) => !held.has(id)))
  return unseen ? { reason: 'after_as_of', path: unseen.path } : findingProblem(snapshot)
}

function deliveryProblem(
  { position, event }: ShadowDelivery,
  { asOf, subject }: Pick<ShadowSnapshot, 'asOf' | 'subject'>
): ShadowRefusal | null {
  if (
    event.scope.project !== subject.project ||
    event.scope.host !== subject.host ||
    event.scope.run !== subject.run
  ) {
    return 'foreign_scope'
  }
  const observedLater =
    !isTrajectoryUnknown(event.observedAt) && Date.parse(event.observedAt) > Date.parse(asOf.at)
  return position > asOf.position || observedLater ? 'after_as_of' : null
}

function isOversized(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('prefix' in value)) {
    return false
  }
  const { prefix } = value
  return (
    typeof prefix === 'object' &&
    prefix !== null &&
    'deliveries' in prefix &&
    Array.isArray(prefix.deliveries) &&
    prefix.deliveries.length > SHADOW_EVENT_LIMIT
  )
}

/**
 * Validates a snapshot as received. Anything from after the as-of point, any field the schema
 * doesn't name and any withheld ID refuses the whole input, so a leak can't pass unnoticed.
 */
export function readShadowSnapshot(
  value: unknown,
  /** IDs the policy may not see, such as hidden checks and holdout runs. */
  { withheld }: { withheld: ReadonlySet<string> }
): ShadowSnapshotRead {
  const refuse = (reason: ShadowRefusal, path: string): ShadowSnapshotRead => ({
    status: 'refused',
    reason,
    path
  })
  if (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    typeof value.version === 'number' &&
    value.version !== SHADOW_SNAPSHOT_VERSION
  ) {
    return refuse('unsupported_version', 'version')
  }
  if (isOversized(value)) {
    return refuse('too_large', 'prefix.deliveries')
  }
  const parsed = SnapshotSchema.safeParse(value)
  if (!parsed.success) {
    // Deeper segments can hold a key the caller made up.
    return refuse('malformed_input', parsed.error.issues[0]?.path.slice(0, 2).join('.') ?? '')
  }
  const { data } = parsed
  const deliveries: ShadowDelivery[] = []
  const positions = new Set<number>()
  for (const { position, first = position, event } of data.prefix.deliveries) {
    const read = readTrajectoryEvent(event)
    if (read.status !== 'read') {
      return refuse('unreadable_event', 'prefix.deliveries')
    }
    const delivery = { position, first, event: read.event }
    const problem =
      positions.has(position) || first > position
        ? 'malformed_input'
        : deliveryProblem(delivery, data)
    if (problem) {
      return refuse(problem, 'prefix.deliveries')
    }
    positions.add(position)
    deliveries.push(delivery)
  }
  const held = collapseDeliveries(deliveries)
  const prefix = {
    deliveries: held.deliveries,
    omitted: data.prefix.omitted,
    conflicts: held.conflicts.length
  }
  const snapshot = { ...data, prefix }
  if (withheld.size > 0 && hasWithheld({ ...data, prefix: deliveries }, withheld)) {
    return refuse('withheld_reference', '')
  }
  const problem = inputProblem(snapshot)
  return problem ? refuse(problem.reason, problem.path) : { status: 'read', snapshot }
}
