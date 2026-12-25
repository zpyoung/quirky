import {
  artifactChangeProblems,
  diffArtifacts,
  type ArtifactChange
} from '../evidence/artifact-changes'
import type { JsonValue } from '../evidence/canonical-digest'
import {
  candidateRefSchema,
  configurationDigest,
  decisionReason,
  type CandidateRef,
  type DecisionReason
} from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'

const DRAFT_LIMITS = { depth: 64, values: 50_000, changes: 1000, pathLength: 1024 } as const

/** Whether plain JSON is small enough to digest, compare and store without failing. */
export function isReadableJson(root: unknown): boolean {
  const pending = [{ value: root, depth: 0 }]
  let seen = 1
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const { value, depth } = entry
    if (value === null || typeof value === 'boolean' || typeof value === 'string') {
      continue
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        return false
      }
      continue
    }
    const prototype: unknown = typeof value === 'object' ? Object.getPrototypeOf(value) : undefined
    if (
      typeof value !== 'object' ||
      !(Array.isArray(value) || prototype === Object.prototype || prototype === null)
    ) {
      return false
    }
    const children: unknown[] = Array.isArray(value) ? value : Object.values(value)
    seen += children.length
    if (depth === DRAFT_LIMITS.depth || seen > DRAFT_LIMITS.values) {
      return false
    }
    for (const child of children) {
      pending.push({ value: child, depth: depth + 1 })
    }
  }
  return true
}

/** How the execution owner digests an artifact, so a claimed digest is recomputed, never trusted. */
export type DigestArtifact = (artifact: JsonValue) => {
  definition: string
  contextPolicy: string | null
}

export type DraftValidation =
  | { ok: true; candidate: CandidateRef; changes: ArtifactChange[]; digest: string }
  | { ok: false; kind: 'invalid' | 'duplicate'; reasons: DecisionReason[] }

export function matchesArtifact(
  { configuration }: CandidateRef,
  artifact: JsonValue,
  digestArtifact: DigestArtifact
): boolean {
  const { definition, contextPolicy } = digestArtifact(artifact)
  return (
    configuration.definition.digest === definition &&
    (configuration.contextPolicy?.digest ?? null) === contextPolicy
  )
}

function protectedInputProblems(
  expected: Readonly<Record<string, string>>,
  actual: Readonly<Record<string, string>>
): DecisionReason[] {
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .sort()
    .filter(
      (name) =>
        !Object.hasOwn(expected, name) ||
        !Object.hasOwn(actual, name) ||
        expected[name] !== actual[name]
    )
    .map((name) => decisionReason('protected_input_changed', name))
}

/** Always compares with the frozen baseline, so allowed small steps can't add up to a forbidden one. */
export function validateDraft(input: {
  objective: SearchObjective
  baselineArtifact: JsonValue
  draftArtifact: JsonValue
  draft: unknown
  /** Digests measured where the draft was made. */
  protectedInputs: Readonly<Record<string, string>>
  /** Candidates this search has already taken in. */
  seen: readonly { attemptId: string; digest: string }[]
  digestArtifact: DigestArtifact
}): DraftValidation {
  const { objective, baselineArtifact, draftArtifact, digestArtifact } = input
  const parsed = candidateRefSchema.safeParse(input.draft)
  if (!parsed.success) {
    return { ok: false, kind: 'invalid', reasons: [decisionReason('draft_malformed')] }
  }
  const candidate = parsed.data
  const { baseline } = objective
  const baselineDigest = configurationDigest(baseline.configuration)
  const changes = diffArtifacts(baselineArtifact, draftArtifact)
  if (
    changes.length > DRAFT_LIMITS.changes ||
    changes.some(({ path }) => path.length > DRAFT_LIMITS.pathLength)
  ) {
    return { ok: false, kind: 'invalid', reasons: [decisionReason('draft_change_too_large')] }
  }
  const reasons = [
    ...(matchesArtifact(baseline, baselineArtifact, digestArtifact)
      ? []
      : [decisionReason('baseline_artifact_mismatch', baseline.id)]),
    ...(matchesArtifact(candidate, draftArtifact, digestArtifact)
      ? []
      : [decisionReason('candidate_digest_mismatch', candidate.id)]),
    ...(candidate.parentDigest === baselineDigest
      ? []
      : [decisionReason('parent_is_not_baseline', candidate.parentDigest)]),
    ...candidate.capabilities
      .filter((capability) => !baseline.capabilities.includes(capability))
      .map((capability) => decisionReason('capability_requested', capability)),
    ...protectedInputProblems(objective.protectedInputs, input.protectedInputs),
    ...artifactChangeProblems(changes, objective.allowedChanges, objective.protectedPaths)
  ]
  if (reasons.length > 0) {
    return { ok: false, kind: 'invalid', reasons }
  }
  const digest = configurationDigest(candidate.configuration)
  const earlier = input.seen.find((entry) => entry.digest === digest)
  if (changes.length === 0 || digest === baselineDigest || earlier) {
    return {
      ok: false,
      kind: 'duplicate',
      reasons: [decisionReason('duplicate_candidate', earlier?.attemptId ?? 'baseline')]
    }
  }
  return { ok: true, candidate, changes, digest }
}
