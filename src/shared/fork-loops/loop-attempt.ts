import { z } from 'zod'
import {
  ATTEMPT_HISTORY_EVENT_LIMIT,
  normalizeFailureOutput,
  type AttemptAction,
  type AttemptHistory,
  type AttemptHistoryEvent
} from '../../packages/plugin-sdk/attempt-history'
import { stripAnsiEscapeSequences } from '../ansi-escape-sequences'
import { sanitizeCrashReportString } from '../crash-report-redaction'
import { stripCredentialsFromMessage } from '../git-remote-error'
import { agentUsageQualitySchema } from '../plugins/agent-usage'
import { sha256 } from '../sha256'
import { stripUnsafeDisplayCharacters } from '../skill-display-text'
import type { CheckOutcome } from './loop-types'

export const LOOP_ATTEMPT_VERSION = 1
export const LOOP_ATTEMPT_TEXT_MAX_LENGTH = 200
export const LOOP_ATTEMPT_OBSERVATION_LIMIT = 20
export const LOOP_ATTEMPT_EVIDENCE_LIMIT = 16

// Redaction reads no further, so a huge line can't block the process.
const SCANNED_TEXT_CHARS = 20_000
const OPERATION_LIMIT = 32
const SIGNATURE_LINES = 40
// The check runner keeps this much of each stream, so a tail this long can start mid-line.
const CHECK_TAIL_CHARS = 4000

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const DIGEST = /^[0-9a-f]{64}$/
// The crash redactor misses prefixed names such as GITHUB_TOKEN, command flags and web tokens.
const SECRET_ASSIGNMENT =
  /([A-Za-z0-9_-]{0,64}(?:token|secret|passw(?:or)?d|credential|authorization|cookie|api[_-]?key|access[_-]?key)[A-Za-z0-9_-]{0,64}\\?["']?\s*(?:=>|[:=])\s*|--?[A-Za-z0-9-]{0,64}(?:token|secret|password|api-?key)\s+)(?:(?:Bearer|Basic|Token)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi
const WEB_TOKEN = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?/g
// Stripe, npm, Hugging Face and Google keys.
const PROVIDER_TOKEN =
  /\b(?:[rs]k_(?:live|test)_[A-Za-z0-9]{10,}|(?:npm|hf)_[A-Za-z0-9]{30,}|AIza[A-Za-z0-9_-]{30,}|ya29\.[A-Za-z0-9_-]{10,})/g

const CountSchema = z.number().int().nonnegative()
const IdentifierSchema = z.string().regex(IDENTIFIER)
const TextSchema = z.string().min(1).max(LOOP_ATTEMPT_TEXT_MAX_LENGTH)
const ReliabilitySchema = z.enum(['stable', 'noisy'])

export const LoopAttemptObservationSchema = z.object({
  /** Stable across attempts, so a pass can be compared with a later failure. */
  id: IdentifierSchema,
  source: z.enum(['check', 'evaluator', 'measure', 'constraint']),
  outcome: z.enum(['passed', 'failed', 'unknown']),
  reliability: ReliabilitySchema,
  summary: TextSchema.nullable()
})
export type LoopAttemptObservation = z.infer<typeof LoopAttemptObservationSchema>

export const LoopAttemptMeasurementSchema = z.object({
  value: z.number(),
  unit: TextSchema,
  reliability: ReliabilitySchema,
  better: z.enum(['up', 'down']),
  /** The minimum meaningful change. Zero means any change counts. */
  minimumChange: z.number().nonnegative(),
  target: z.number().nullable()
})
export type LoopAttemptMeasurement = z.infer<typeof LoopAttemptMeasurementSchema>

export const LoopAttemptClaimsSchema = z.object({
  hypothesis: TextSchema.nullable(),
  approach: TextSchema.nullable()
})
export type LoopAttemptClaims = z.infer<typeof LoopAttemptClaimsSchema>

export const LoopAttemptScopeSchema = z.object({
  objectiveRevision: IdentifierSchema,
  queueItemId: IdentifierSchema.nullable(),
  measureDefinition: IdentifierSchema.nullable()
})
export type LoopAttemptScope = z.infer<typeof LoopAttemptScopeSchema>

export const LoopAttemptEvidenceSchema = z.object({
  kind: z.enum(['output', 'check', 'evaluator', 'tree', 'checkpoint']),
  ref: IdentifierSchema
})
export type LoopAttemptEvidence = z.infer<typeof LoopAttemptEvidenceSchema>

// Not strict: a field from a newer host is dropped, so it neither hides the row nor gets stored.
export const LoopAttemptSchema = z.object({
  version: z.literal(LOOP_ATTEMPT_VERSION),
  loopId: z.string().min(1).max(128),
  n: CountSchema,
  attempt: CountSchema,
  scope: LoopAttemptScopeSchema,
  input: z.object({
    /** What the result is measured against. Never includes the worker's own edits. */
    identity: IdentifierSchema.nullable(),
    parentCheckpoint: IdentifierSchema.nullable(),
    /** The attempt started from a restored checkpoint, not from where the last one stopped. */
    restored: z.boolean(),
    /** The user added a note or edited the loop since the previous attempt. */
    steered: z.boolean()
  }),
  /** The worker's own words. Signals use them only to tell approaches apart. */
  claimed: LoopAttemptClaimsSchema,
  /** Only what the host measured. */
  verified: z.object({
    observations: z.array(LoopAttemptObservationSchema).max(LOOP_ATTEMPT_OBSERVATION_LIMIT),
    measurement: LoopAttemptMeasurementSchema.nullable(),
    delta: z
      .object({ value: z.number(), unit: TextSchema, reliability: ReliabilitySchema })
      .nullable(),
    failureSignature: z.string().regex(DIGEST).nullable(),
    treeAfter: IdentifierSchema.nullable(),
    /** Null when changes can't be measured, as in a folder workspace. */
    changedPaths: CountSchema.nullable(),
    /** Null when the objective declares no scope or it wasn't measured. */
    inScope: z.boolean().nullable()
  }),
  activity: z.enum(['work', 'diagnosis', 'waiting', 'healthy']),
  time: z.object({
    startedAt: CountSchema,
    endedAt: CountSchema,
    activeMs: CountSchema,
    /** `activeMs` is 0 only because the process died before anyone could measure it. */
    activeMsUnknown: z.literal(true).optional(),
    externalWaitMs: CountSchema
  }),
  cost: z
    .object({
      micros: CountSchema.nullable(),
      quality: agentUsageQualitySchema,
      operationIds: z.array(IdentifierSchema).max(OPERATION_LIMIT)
    })
    .refine((cost) => (cost.micros === null) === (cost.quality === 'unavailable'), {
      message: 'An unknown cost is null and unavailable, never zero'
    }),
  disposition: z.enum([
    'advanced',
    'unchanged',
    'regressed',
    'unverified',
    'crashed',
    'stopped',
    'interrupted'
  ]),
  /** What the loop did next. Null until the next decision. */
  actionTaken: TextSchema.nullable(),
  evidence: z.array(LoopAttemptEvidenceSchema).max(LOOP_ATTEMPT_EVIDENCE_LIMIT),
  /** Entries left out to stay inside the limits. */
  dropped: z.object({
    observations: CountSchema,
    evidence: CountSchema,
    operationIds: CountSchema
  })
})
export type LoopAttempt = z.infer<typeof LoopAttemptSchema>
export type LoopAttemptDraft = Omit<LoopAttempt, 'version' | 'dropped'>

function digest(value: string): string {
  return Array.from(sha256(new TextEncoder().encode(value)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

/** One redacted line of at most 200 characters, or null when nothing readable is left. */
export function redactLoopAttemptText(value: string | null): string | null {
  if (value === null) {
    return null
  }
  const line = stripUnsafeDisplayCharacters(
    stripAnsiEscapeSequences(value.slice(0, SCANNED_TEXT_CHARS)).replace(/\s+/g, ' ')
  ).trim()
  const redacted = stripCredentialsFromMessage(line)
    .replace(WEB_TOKEN, '[redacted-secret]')
    .replace(PROVIDER_TOKEN, '[redacted-secret]')
    .replace(SECRET_ASSIGNMENT, '$1[redacted]')
  // Shortened last, so a token can't be cut to a length its pattern misses.
  return (
    sanitizeCrashReportString(redacted, Number.POSITIVE_INFINITY)
      .slice(0, LOOP_ATTEMPT_TEXT_MAX_LENGTH)
      // Half of a character cut in two would change when stored.
      .replace(/[\uD800-\uDBFF]$/, '')
      .trim() || null
  )
}

function isPlainIdentifier(value: string): boolean {
  return IDENTIFIER.test(value) && redactLoopAttemptText(value) === value
}

/** A command or text given as an ID is hashed: it still compares, but can't be read back. */
function identifier(value: string): string {
  return isPlainIdentifier(value) ? value : `sha256:${digest(value)}`
}

function optionalIdentifier(value: string | null): string | null {
  return value === null ? null : identifier(value)
}

/** Redacts, bounds and validates an attempt. Every stored or sent attempt must come from here. */
export function createLoopAttempt(draft: LoopAttemptDraft): LoopAttempt {
  const { scope, input, claimed, verified, cost } = draft
  // Failures first, so the limit can't hide one.
  const observations = [...verified.observations]
    .sort((left, right) => Number(right.outcome === 'failed') - Number(left.outcome === 'failed'))
    .slice(0, LOOP_ATTEMPT_OBSERVATION_LIMIT)
  const evidence = draft.evidence
    .filter(({ ref }) => isPlainIdentifier(ref))
    .slice(0, LOOP_ATTEMPT_EVIDENCE_LIMIT)
  const operationIds = cost.operationIds.slice(0, OPERATION_LIMIT)
  return LoopAttemptSchema.parse({
    ...draft,
    version: LOOP_ATTEMPT_VERSION,
    scope: {
      objectiveRevision: identifier(scope.objectiveRevision),
      queueItemId: optionalIdentifier(scope.queueItemId),
      measureDefinition: optionalIdentifier(scope.measureDefinition)
    },
    input: {
      ...input,
      identity: optionalIdentifier(input.identity),
      parentCheckpoint: optionalIdentifier(input.parentCheckpoint)
    },
    claimed: {
      hypothesis: redactLoopAttemptText(claimed.hypothesis),
      approach: redactLoopAttemptText(claimed.approach)
    },
    verified: {
      ...verified,
      observations: observations.map((observation) => ({
        ...observation,
        id: identifier(observation.id),
        summary: redactLoopAttemptText(observation.summary)
      })),
      measurement: verified.measurement && {
        ...verified.measurement,
        unit: redactLoopAttemptText(verified.measurement.unit) ?? 'value'
      },
      delta: verified.delta && {
        ...verified.delta,
        unit: redactLoopAttemptText(verified.delta.unit) ?? 'value'
      },
      treeAfter: optionalIdentifier(verified.treeAfter)
    },
    cost: { ...cost, operationIds: operationIds.map(identifier) },
    actionTaken: redactLoopAttemptText(draft.actionTaken),
    evidence,
    dropped: {
      observations: verified.observations.length - observations.length,
      evidence: draft.evidence.length - evidence.length,
      operationIds: cost.operationIds.length - operationIds.length
    }
  })
}

/** A filed attempt with its later cost or follow-up. It still says what filing it left out. */
export function amendLoopAttempt(
  attempt: LoopAttempt,
  change: Partial<Pick<LoopAttempt, 'cost' | 'actionTaken'>>
): LoopAttempt {
  const { dropped, ...amended } = createLoopAttempt({ ...attempt, ...change })
  const { operationIds } = change.cost ? dropped : attempt.dropped
  return { ...amended, dropped: { ...attempt.dropped, operationIds } }
}

function signatureLines(tail: string): string {
  const lines = normalizeFailureOutput(stripAnsiEscapeSequences(tail)).split('\n')
  return (tail.length >= CHECK_TAIL_CHARS ? lines.slice(1) : lines)
    .slice(-SIGNATURE_LINES)
    .join('\n')
}

/**
 * Identifies a check failure across attempts. Null when the check passed or didn't run, and when
 * it printed nothing: a bare exit code can't show that two failures are the same.
 */
export function checkFailureSignature(check: CheckOutcome | null): string | null {
  if (!check?.ran || check.pass) {
    return null
  }
  const stdout = signatureLines(check.stdoutTail)
  const stderr = signatureLines(check.stderrTail)
  return stdout === '' && stderr === ''
    ? null
    : digest(JSON.stringify([check.exitCode, check.timedOut, stdout, stderr]))
}

const CHECK_DELTA_BY_DISPOSITION: Partial<
  Record<LoopAttempt['disposition'], AttemptAction['checkDelta']>
> = { advanced: 'improved', unchanged: 'unchanged', regressed: 'worse' }

const ACTION_OUTCOME = { passed: 'succeeded', failed: 'failed', unknown: 'unknown' } as const

function checkAction(attempt: LoopAttempt, change: AttemptAction['change']): AttemptAction | null {
  const { scope, verified, input } = attempt
  const checks = verified.observations.filter(({ source }) => source === 'check')
  if (checks.length === 0 || scope.measureDefinition === null) {
    return null
  }
  const outcome = checks.some((check) => check.outcome === 'failed')
    ? 'failed'
    : checks.every((check) => check.outcome === 'passed')
      ? 'passed'
      : 'unknown'
  return {
    kind: 'action',
    id: `attempt:${attempt.n}:${attempt.attempt}`,
    attempt: { n: attempt.n, attempt: attempt.attempt },
    scope: digest(JSON.stringify([attempt.loopId, scope.objectiveRevision, scope.queueItemId])),
    actor: 'host',
    input: input.identity,
    command: digest(scope.measureDefinition),
    outcome: ACTION_OUTCOME[outcome],
    errorSignature: outcome === 'failed' ? verified.failureSignature : null,
    change,
    checkDelta: CHECK_DELTA_BY_DISPOSITION[attempt.disposition] ?? 'unknown',
    otherActivity: null
  }
}

function combinedChange(attempts: readonly LoopAttempt[]): AttemptAction['change'] {
  const counts = attempts.map(({ verified }) => verified.changedPaths)
  if (counts.some((count) => count !== null && count > 0)) {
    return 'changed'
  }
  return counts.includes(null) ? 'unknown' : 'unchanged'
}

/** The loop's own checks as a portable history. The worker's commands aren't visible here. */
export function toAttemptHistory(
  attempts: readonly LoopAttempt[],
  { droppedAttempts, ending }: { droppedAttempts: number; ending: AttemptHistory['ending'] }
): AttemptHistory {
  const actions: AttemptAction[] = []
  let unreported = 0
  attempts.forEach((attempt, index) => {
    // An attempt that never reached its check still changed files.
    const action = checkAction(attempt, combinedChange(attempts.slice(unreported, index + 1)))
    if (action) {
      actions.push(action)
      unreported = index + 1
    }
  })
  const kept = actions.slice(-(ATTEMPT_HISTORY_EVENT_LIMIT - 1))
  const missing = droppedAttempts + actions.length - kept.length
  const gap: AttemptHistoryEvent[] =
    missing > 0 ? [{ kind: 'gap', id: 'dropped', reason: 'dropped', missing }] : []
  return { version: 1, coverage: 'checks-only', ending, events: [...gap, ...kept] }
}
