import { z } from 'zod'
import type {
  ComparisonConstraint,
  ObjectiveMeasurement
} from '../../packages/plugin-sdk/objective-comparison'

const RUBRIC_CRITERION_LIMIT = 20
export const RUBRIC_LEVEL_LIMIT = 6
export const RUBRIC_QUOTE_MIN_CHARS = 12
const RATIONALE_MAX_CHARS = 500

// 64, so a prefixed ID such as `mandatory_unknown:<id>` still fits a 128-character reason
export const RubricTokenSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/)

function boundedText(maxChars: number) {
  return z
    .string()
    .max(maxChars)
    .refine((text) => text.trim() !== '')
}

function isUnique(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length
}

/** `test-report` is only output of a command the host ran, never a file a worker wrote. */
export const RubricEvidenceKindSchema = z.enum(['text', 'diff', 'test-report', 'screenshot'])
export type RubricEvidenceKind = z.infer<typeof RubricEvidenceKindSchema>

const RubricCriterionSchema = z
  .object({
    id: RubricTokenSchema,
    name: boundedText(200),
    /** Failing a mandatory criterion fails the rubric. A preference never affects the outcome. */
    role: z.enum(['mandatory', 'scored', 'preference']),
    /** Ascending scores, each tied to something that can be observed. */
    anchors: z
      .array(z.object({ score: z.number().int(), observable: boundedText(1000) }).strict())
      .min(2)
      .max(RUBRIC_LEVEL_LIMIT)
      .refine((anchors) =>
        anchors.every(({ score }, index) => score > (anchors[index - 1]?.score ?? -Infinity))
      ),
    /** The lowest anchor score that passes. */
    passAt: z.number().int(),
    evidence: z.array(RubricEvidenceKindSchema).min(1).refine(isUnique),
    /** The artifacts it is judged on, all of them needed. Absent means any of a kind it asks for. */
    artifacts: z.array(RubricTokenSchema).min(1).refine(isUnique).optional()
  })
  .strict()
  // the lowest anchor can't be a pass, or every judged result would qualify
  .refine(({ anchors, passAt }) => anchors.findIndex(({ score }) => score === passAt) > 0, {
    path: ['passAt']
  })
export type RubricCriterion = z.infer<typeof RubricCriterionSchema>

const NO_REQUIREMENT = 'rubric_has_no_requirement'

export const RubricDefinitionSchema = z
  .object({
    version: z.literal(1),
    id: RubricTokenSchema,
    revision: z.number().int().min(1),
    criteria: z.array(RubricCriterionSchema).min(1).max(RUBRIC_CRITERION_LIMIT),
    /** How many `scored` criteria must pass. */
    minimumScored: z.number().int().min(0)
  })
  .strict()
  .refine(({ criteria }) => isUnique(criteria.map(({ id }) => id)), { path: ['criteria'] })
  .refine(
    ({ criteria, minimumScored }) =>
      minimumScored <= criteria.filter(({ role }) => role === 'scored').length,
    { path: ['minimumScored'] }
  )
  // a rubric that nothing can fail would certify anything
  .refine(
    ({ criteria, minimumScored }) =>
      minimumScored > 0 || criteria.some(({ role }) => role === 'mandatory'),
    { message: NO_REQUIREMENT }
  )
export type RubricDefinition = z.infer<typeof RubricDefinitionSchema>

const VersionedSchema = z.object({ version: z.number() })

/** Returns why a rubric can't be used, or null when it can. */
export function rubricProblem(value: unknown): string | null {
  const parsed = RubricDefinitionSchema.safeParse(value)
  if (parsed.success) {
    return null
  }
  const versioned = VersionedSchema.safeParse(value)
  if (versioned.success && versioned.data.version !== 1) {
    return 'unsupported_version'
  }
  return parsed.error.issues.some(({ message }) => message === NO_REQUIREMENT)
    ? NO_REQUIREMENT
    : 'malformed_rubric'
}

export type RubricArtifact = {
  id: string
  kind: RubricEvidenceKind
  /** The exact text the assessor saw, or null for an image. */
  text: string | null
  unavailable: string | null
}

/** One assessor call's raw answers by criterion ID. Untyped because a model wrote them. */
export type AssessorAnswers = Record<string, unknown>

export type CriterionStatus = 'pass' | 'fail' | 'unknown'
type CriterionJudgment = {
  status: CriterionStatus
  score: number | null
  reason: string | null
  evidence: string[]
  rationale: string | null
}
/** `code` is the artifact's own reason, or `not_selected` or `text_unavailable`. */
type MissingRubricEvidence = {
  kind: RubricEvidenceKind
  code: string
  /** Set when the criterion names its artifacts. */
  artifactId?: string
}
export type CriterionResult = {
  id: string
  role: RubricCriterion['role']
  status: CriterionStatus
  reason: string | null
  disagreement: boolean
  missingEvidence: MissingRubricEvidence[]
  /** One per call, failed calls included. */
  judgments: CriterionJudgment[]
}
export type RubricAssessment = {
  outcome: CriterionStatus
  reasons: string[]
  criteria: CriterionResult[]
}

/** What an assessor may say about one criterion; anything else it wrote is dropped. */
export const AssessorAnswerSchema = z.object({
  score: z.number().nullable(),
  evidence: z
    .array(z.object({ artifactId: z.string(), quote: z.string().nullish() }))
    .catch(() => []),
  rationale: z.string().nullable().catch(null)
})

const ASSESSOR_FAILED = 'assessor_failed'
const NOT_FOUND = 'not_found'
const ASSESSORS_DISAGREE = 'assessors_disagree'

function unknownJudgment(reason: string): CriterionJudgment {
  return { status: 'unknown', score: null, reason, evidence: [], rationale: null }
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function isUsable({ kind, text, unavailable }: RubricArtifact): boolean {
  return unavailable === null && (kind === 'screenshot' || text !== null)
}

/** Whether `quote` is long enough to mean something and really occurs in `text`. */
export function rubricQuoteIsReal(quote: string, text: string): boolean {
  const wanted = collapseWhitespace(quote)
  const actual = collapseWhitespace(text)
  return (
    wanted !== '' &&
    wanted.length >= Math.min(RUBRIC_QUOTE_MIN_CHARS, actual.length) &&
    actual.includes(wanted)
  )
}

function missingEvidenceOf(
  criterion: RubricCriterion,
  artifacts: readonly RubricArtifact[]
): MissingRubricEvidence[] {
  const { artifacts: named } = criterion
  if (named) {
    const judged = artifacts.filter(({ id }) => named.includes(id))
    return judged.length < named.length
      ? criterion.evidence.map((kind) => ({ kind, code: 'not_selected' }))
      : judged
          .filter((artifact) => !isUsable(artifact))
          .map(({ id, kind, unavailable }) => ({
            kind,
            code: unavailable ?? 'text_unavailable',
            artifactId: id
          }))
  }
  return criterion.evidence.flatMap((kind) => {
    const selected = artifacts.filter((artifact) => artifact.kind === kind)
    if (selected.some(isUsable)) {
      return []
    }
    const codes = selected.map(({ unavailable }) => unavailable ?? 'text_unavailable')
    // one usable artifact is enough, so name the reason the work can fix when there is one
    return [{ kind, code: codes.includes(NOT_FOUND) ? NOT_FOUND : (codes[0] ?? 'not_selected') }]
  })
}

/** Judges one answer for one criterion. The host decides the status, never the assessor. */
function judgeAnswer(
  criterion: RubricCriterion,
  answers: AssessorAnswers,
  artifacts: readonly RubricArtifact[]
): CriterionJudgment {
  const parsed = AssessorAnswerSchema.safeParse(
    Object.hasOwn(answers, criterion.id) ? answers[criterion.id] : null
  )
  if (!parsed.success) {
    return unknownJudgment('not_judged')
  }
  const { score, evidence, rationale } = parsed.data
  if (score === null) {
    return unknownJudgment('assessor_unsure')
  }
  if (!criterion.anchors.some((anchor) => anchor.score === score)) {
    return unknownJudgment('score_not_an_anchor')
  }
  const { artifacts: named } = criterion
  // a score that rests on another criterion's files says nothing about this one
  if (
    named &&
    evidence.some(
      ({ artifactId }) =>
        !named.includes(artifactId) && artifacts.some(({ id }) => id === artifactId)
    )
  ) {
    return unknownJudgment('cites_other_artifact')
  }
  const cited = evidence.flatMap(({ artifactId, quote }) => {
    const artifact = artifacts.find((entry) => entry.id === artifactId && isUsable(entry))
    return artifact ? [{ artifact, quote: quote ?? '' }] : []
  })
  if (cited.length === 0) {
    return unknownJudgment('no_evidence_cited')
  }
  const passes = score >= criterion.passAt
  if (passes) {
    const uncited = criterion.evidence.find(
      (kind) => !cited.some(({ artifact }) => artifact.kind === kind)
    )
    if (uncited) {
      return unknownJudgment(`required_evidence_not_cited:${uncited}`)
    }
    // absence can't be quoted, so only a passing claim must quote text that is really there
    const isUnsupported = cited.some(
      ({ artifact, quote }) =>
        artifact.kind !== 'screenshot' && !rubricQuoteIsReal(quote, artifact.text ?? '')
    )
    if (isUnsupported) {
      return unknownJudgment('quote_not_found')
    }
  }
  return {
    status: passes ? 'pass' : 'fail',
    score,
    reason: null,
    evidence: [...new Set(cited.map(({ artifact }) => artifact.id))],
    rationale:
      rationale === null ? null : collapseWhitespace(rationale).slice(0, RATIONALE_MAX_CHARS)
  }
}

function settleCriterion(
  criterion: RubricCriterion,
  samples: readonly (AssessorAnswers | null)[],
  artifacts: readonly RubricArtifact[]
): CriterionResult {
  const missingEvidence = missingEvidenceOf(criterion, artifacts)
  const missingReason = missingEvidence[0] ? `evidence_missing:${missingEvidence[0].kind}` : null
  const judgments = samples.map((sample) =>
    sample === null
      ? unknownJudgment(ASSESSOR_FAILED)
      : missingReason
        ? unknownJudgment(missingReason)
        : judgeAnswer(criterion, sample, artifacts)
  )
  // an outage is not an opinion, so a failed call has no vote
  const votes = judgments.filter(({ reason }) => reason !== ASSESSOR_FAILED)
  const passes = votes.filter(({ status }) => status === 'pass').length
  const fails = votes.filter(({ status }) => status === 'fail').length
  const disagreement = passes > 0 && fails > 0
  const majority = votes.length / 2
  // one opposing judgment is enough to keep a mandatory criterion from passing
  const status =
    passes > majority && (criterion.role !== 'mandatory' || fails === 0)
      ? 'pass'
      : fails > majority
        ? 'fail'
        : 'unknown'
  const reason =
    status !== 'unknown'
      ? null
      : (missingReason ??
        (disagreement
          ? ASSESSORS_DISAGREE
          : ([...votes, ...judgments].find((entry) => entry.reason !== null)?.reason ??
            'not_judged')))
  return {
    id: criterion.id,
    role: criterion.role,
    status,
    reason,
    disagreement,
    missingEvidence,
    judgments
  }
}

const SCORED_MINIMUM_UNKNOWN = 'scored_minimum_unknown'

function settleOutcome(
  rubric: RubricDefinition,
  criteria: readonly CriterionResult[],
  constraints: readonly ComparisonConstraint[]
): Pick<RubricAssessment, 'outcome' | 'reasons'> {
  const idsOf = (role: RubricCriterion['role'], status: CriterionStatus) =>
    criteria.filter((entry) => entry.role === role && entry.status === status).map(({ id }) => id)
  const passed = idsOf('scored', 'pass').length
  const failed = [
    ...constraints
      .filter(({ status }) => status === 'failed')
      .map(({ id }) => `constraint_failed:${id}`),
    ...idsOf('mandatory', 'fail').map((id) => `mandatory_failed:${id}`),
    ...(passed + idsOf('scored', 'unknown').length < rubric.minimumScored
      ? ['scored_below_minimum']
      : [])
  ]
  if (failed.length > 0) {
    return { outcome: 'fail', reasons: failed }
  }
  const unknown = [
    ...constraints
      .filter(({ status }) => status !== 'passed')
      .map(({ id }) => `constraint_unknown:${id}`),
    ...idsOf('mandatory', 'unknown').map((id) => `mandatory_unknown:${id}`),
    ...(passed < rubric.minimumScored ? [SCORED_MINIMUM_UNKNOWN] : [])
  ]
  return { outcome: unknown.length > 0 ? 'unknown' : 'pass', reasons: unknown }
}

/**
 * Turns raw assessor answers into a judgment. `samples` holds one entry per call: its answers, or
 * null when the call failed. `constraints` must hold a row for every configured constraint, because
 * an omitted one can't be noticed here. A verified quote proves the text is in the artifact, not that
 * it is true, so mandatory facts also need a machine check.
 */
export function assessRubric(input: {
  rubric: RubricDefinition
  artifacts: readonly RubricArtifact[]
  samples: readonly (AssessorAnswers | null)[]
  constraints: readonly ComparisonConstraint[]
}): RubricAssessment {
  const { rubric, artifacts, samples, constraints } = input
  const problem = rubricProblem(rubric)
  if (problem) {
    return { outcome: 'unknown', reasons: [problem], criteria: [] }
  }
  const criteria = rubric.criteria.map((criterion) =>
    settleCriterion(criterion, samples, artifacts)
  )
  return { ...settleOutcome(rubric, criteria, constraints), criteria }
}

/** The criteria that keep an unknown judgment open. */
function openCriteria({ criteria, reasons }: RubricAssessment): CriterionResult[] {
  return criteria.filter(
    ({ role, status }) =>
      status === 'unknown' &&
      (role === 'mandatory' || (role === 'scored' && reasons.includes(SCORED_MINIMUM_UNKNOWN)))
  )
}

// the next round measures these again
const NOT_MEASURED_YET = ['check_not_run', 'changes_unmeasured']

/** Whether the work or the next round of checks still brings evidence that is missing with `code`. */
export function isEvidenceStillToCome(code: string): boolean {
  return code === NOT_FOUND || NOT_MEASURED_YET.includes(code)
}

/**
 * The code of what only a person can settle: evidence that can't be shown to an assessor, or
 * assessors that still disagree. Null while the work or another try could still settle it.
 */
export function personNeededFor(
  assessment: RubricAssessment,
  spent: Parameters<typeof nextAssessmentStep>[1]
): string | null {
  if (nextAssessmentStep(assessment, spent) !== 'escalate') {
    return null
  }
  for (const { reason, missingEvidence } of openCriteria(assessment)) {
    const lasting = missingEvidence.find(({ code }) => !isEvidenceStillToCome(code))
    if (lasting) {
      return `evidence_missing:${lasting.kind}:${lasting.code}`
    }
    if (reason === ASSESSORS_DISAGREE) {
      return reason
    }
  }
  return null
}

type AssessmentStep = 'settled' | 'needs-evidence' | 'reassess' | 'escalate'

/**
 * What to do with a judgment. A pass or fail is never re-asked, so a loop can't shop for a pass, and
 * no sample is bought while missing evidence would keep the answer unknown anyway.
 */
export function nextAssessmentStep(
  assessment: RubricAssessment,
  spent: { samplesUsed: number; maxSamples: number; allowanceLeft: boolean }
): AssessmentStep {
  const { outcome, reasons, criteria } = assessment
  if (outcome !== 'unknown') {
    return 'settled'
  }
  const missing = openCriteria(assessment).flatMap(({ missingEvidence }) => missingEvidence)
  // the work can only supply a file that isn't there; an oversized or unreadable one needs the user
  if (missing.some(({ code }) => code !== NOT_FOUND)) {
    return 'escalate'
  }
  if (missing.length > 0 || reasons.some((reason) => reason.startsWith('constraint_unknown:'))) {
    return 'needs-evidence'
  }
  const canAsk = criteria.length > 0 && spent.samplesUsed < spent.maxSamples && spent.allowanceLeft
  return canAsk ? 'reassess' : 'escalate'
}

/**
 * Criterion scores as measurements, to show beside time and cost. The range is unbounded because a
 * few judgments can't support an exclusion: quality excludes a result only through pass or fail.
 */
export function rubricMeasurements(
  assessment: RubricAssessment
): Record<string, ObjectiveMeasurement> {
  return Object.fromEntries(
    assessment.criteria.map(({ id, status, judgments }) => {
      const scored = judgments.flatMap(({ score, evidence }) =>
        score === null ? [] : [{ score, evidence }]
      )
      const scores = scored.map(({ score }) => score).sort((left, right) => left - right)
      const median = scores[Math.floor((scores.length - 1) / 2)]
      const value = status === 'unknown' || median === undefined ? null : median
      const evidenceIds = new Set(scored.flatMap(({ evidence }) => evidence))
      return [
        id,
        {
          value,
          unit: 'rubric-score',
          uncertainty: value === null ? null : { low: null, high: null },
          samples: scores.length,
          reason: value === null ? 'rubric_unknown' : null,
          evidence: [...evidenceIds].map((artifactId) => ({ id: artifactId, digest: null }))
        }
      ]
    })
  )
}
