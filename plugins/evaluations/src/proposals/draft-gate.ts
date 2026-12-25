import type { z } from 'zod'
import { artifactChangeProblems, diffArtifacts } from '../evidence/artifact-changes'
import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import type { MeasuredEffect } from '../evidence/evaluation-verdict'
import {
  configurationDigest,
  decisionReason,
  isSameActor,
  isVisibleToProposers,
  type Actor,
  type CandidateRef,
  type DecisionReason,
  type EvidenceRef
} from '../evidence/evidence-records'
import { objectiveProblems, searchObjectiveDigest } from '../evidence/search-objective'
import type { PatternSupport } from './pattern-support'
import { proposalIdentity, trialIdentity } from './proposal-dedupe'
import {
  draftInputSchema,
  type DraftInput,
  type Proposal,
  type ProposalOrigin,
  type ProposalSource,
  type ProposedChange
} from './proposal-record'

export type DraftGateInput = {
  draft: unknown
  /** Set by the host, so a draft can't claim another author. */
  proposer: Actor
  origin: ProposalOrigin
  support: PatternSupport
  parent: { current: CandidateRef; artifact: JsonValue }
  /** What the host read from the stored candidate. Null when there is none. */
  candidate: {
    artifact: JsonValue
    definitionDigest: string
    capabilities: readonly string[]
  } | null
  /** The host's own records of evidence a draft may cite. */
  evidence: readonly EvidenceRef[]
  /** Parts no proposal may touch, such as gates and scoring. */
  protectedPaths: readonly string[]
  now: number
}

export type DraftGateResult =
  | { kind: 'draft'; proposal: Proposal }
  | { kind: 'observation'; reasons: DecisionReason[] }
  | { kind: 'refused'; reasons: DecisionReason[] }

const SCHEMA_CODES: readonly { path: string; code: string }[] = [
  { path: 'hypothesis.falsifiers', code: 'falsifier_missing' },
  { path: 'minimumUnits', code: 'sample_missing' },
  { path: 'spendLimitMicros', code: 'spend_limit_missing' },
  { path: 'change.objective.allowedChanges', code: 'change_unbounded' },
  { path: 'change.objective.limits', code: 'change_unbounded' },
  { path: 'change.changes', code: 'change_unbounded' }
]

function schemaReasons(error: z.ZodError): DecisionReason[] {
  const reasons = new Map<string, DecisionReason>()
  for (const issue of error.issues) {
    const path = issue.path.map(String).join('.')
    const known = SCHEMA_CODES.find(
      (entry) => path === entry.path || path.startsWith(`${entry.path}.`)
    )
    const code = path === 'change' ? 'change_unbounded' : (known?.code ?? 'draft_invalid')
    const reason = decisionReason(code, path.slice(0, 1024))
    reasons.set(canonicalJson(reason), reason)
  }
  return [...reasons.values()]
}

function addedCapabilities(requested: readonly string[], parent: CandidateRef): DecisionReason[] {
  return [...new Set(requested)]
    .filter((capability) => !parent.capabilities.includes(capability))
    .map((capability) => decisionReason('capability_requested', capability))
}

type Report = (isProblem: boolean, code: string, subject?: string | null) => void

function directProblems(
  change: Extract<ProposedChange, { kind: 'direct' }>,
  { parent, candidate: stored, protectedPaths }: DraftGateInput,
  report: Report
): DecisionReason[] {
  const parentDigest = configurationDigest(parent.current.configuration)
  const { candidate } = change
  report(candidate.parentDigest !== parentDigest, 'parent_mismatch', candidate.id)
  const requested = addedCapabilities(
    [...candidate.capabilities, ...(stored?.capabilities ?? [])],
    parent.current
  )
  if (stored === null) {
    return [decisionReason('candidate_artifact_missing', candidate.id), ...requested]
  }
  report(
    candidate.configuration.definition.digest !== stored.definitionDigest,
    'candidate_digest_mismatch',
    candidate.id
  )
  const actual = diffArtifacts(parent.artifact, stored.artifact)
  const isSameContent = configurationDigest(candidate.configuration) === parentDigest
  const isPolicyChanged =
    candidate.configuration.contextPolicy?.digest !==
    parent.current.configuration.contextPolicy?.digest
  report(isSameContent || (actual.length === 0 && !isPolicyChanged), 'empty_change', candidate.id)
  // The artifact diff doesn't show a policy, so changing one must be the declared and only change.
  report(
    isPolicyChanged !== (change.changeKind === 'context-policy') ||
      (isPolicyChanged && actual.length > 0),
    'change_kind_mismatch',
    candidate.id
  )
  const inOrder = (changes: typeof actual): string => changes.map(canonicalJson).sort().join()
  report(inOrder(actual) !== inOrder(change.changes), 'diff_mismatch', candidate.id)
  const declared = actual.map(({ path }) => ({ kind: change.changeKind, path }))
  return [...artifactChangeProblems(actual, declared, protectedPaths), ...requested]
}

function objectiveMismatches(
  change: Extract<ProposedChange, { kind: 'objective' }>,
  draft: DraftInput,
  { parent, proposer, protectedPaths, now }: DraftGateInput,
  report: Report
): DecisionReason[] {
  const { objective } = change
  const target = objective.metrics.find(({ id }) => id === objective.targetMetricId)
  report(objective.proposalId !== draft.id, 'objective_mismatch', 'proposalId')
  report(!isSameActor(objective.author, proposer), 'objective_mismatch', 'author')
  report(
    configurationDigest(objective.baseline.configuration) !==
      configurationDigest(parent.current.configuration),
    'objective_mismatch',
    'baseline'
  )
  report(
    canonicalJson(objective.cohort) !== canonicalJson(draft.cohort),
    'objective_mismatch',
    'cohort'
  )
  report(
    objective.targetMetricId !== draft.hypothesis.metricId ||
      (target !== undefined && target.direction !== draft.hypothesis.direction),
    'objective_mismatch',
    'targetMetricId'
  )
  report(objective.limits.costMicros > draft.spendLimitMicros, 'objective_exceeds_spend_limit')
  for (const { path } of objective.allowedChanges) {
    report(/^(?:\/\*)+$/.test(path), 'change_unbounded', path)
  }
  for (const path of protectedPaths) {
    report(!objective.protectedPaths.includes(path), 'protected_path_dropped', path)
  }
  return objectiveProblems(objective, now)
}

/** What the draft itself gets wrong, whatever the evidence says. */
function draftProblems(draft: DraftInput, input: DraftGateInput): DecisionReason[] {
  const { parent, support, proposer } = input
  const problems: DecisionReason[] = []
  const report: Report = (isProblem, code, subject = null) => {
    if (isProblem) {
      problems.push(decisionReason(code, subject))
    }
  }
  report(
    configurationDigest(draft.parent.configuration) !==
      configurationDigest(parent.current.configuration),
    'parent_changed',
    draft.parent.id
  )
  report(isSameActor(draft.reviewer, proposer), 'reviewer_is_proposer', proposer.id)
  report(canonicalJson(draft.cohort) !== canonicalJson(support.cohort), 'cohort_mismatch')
  for (const id of draft.evidenceIds) {
    const evidence = input.evidence.find((entry) => entry.id === id)
    if (evidence === undefined) {
      report(true, 'evidence_unknown', id)
      continue
    }
    report(!isVisibleToProposers(evidence), 'sealed_evidence', id)
    report(evidence.origin === 'worker-claim', 'worker_claim', id)
    report(evidence.nature === 'simulated', 'simulated_evidence', id)
  }
  const { change } = draft
  if (change.kind === 'direct') {
    problems.push(...directProblems(change, input, report))
  }
  if (change.kind === 'objective') {
    problems.push(...objectiveMismatches(change, draft, input, report))
    problems.push(...addedCapabilities(change.objective.baseline.capabilities, parent.current))
  }
  return problems
}

function toSource(
  { support, origin, proposer }: DraftGateInput,
  draft: DraftInput,
  inputRevision: string,
  effect: MeasuredEffect
): ProposalSource {
  // Runs that weren't compared change the snapshot and its window, but not this evidence.
  const { snapshotDigest, window } = support
  const content = {
    origin,
    proposer,
    pattern: support.pattern,
    contrast: support.contrast,
    group: support.group,
    inputRevision,
    tasks: support.tasks,
    outcomes: support.outcomes,
    coverage: support.coverage,
    metricId: support.metricId,
    runIds: support.supportingRunIds,
    contraryRunIds: support.contraryRunIds,
    evidenceIds: [...new Set([...support.evidenceIds, ...draft.evidenceIds])].sort(),
    runBases: support.runBases
  }
  const sourceId = `source_${canonicalDigest('proposal-source', content).slice(0, 40)}`
  return { sourceId, ...content, snapshotDigest, window, effect, state: 'current' }
}

/**
 * Turns a measurable, bounded idea into an inactive draft. Weak evidence leaves an observation.
 * The runs, counterexamples and confounders come from the analysis, so a draft can't leave any out.
 */
export function gateDraft(input: DraftGateInput): DraftGateResult {
  const { support, parent, proposer, now } = input
  const parsed = draftInputSchema.safeParse(input.draft)
  if (!parsed.success) {
    return { kind: 'refused', reasons: schemaReasons(parsed.error) }
  }
  const draft = parsed.data
  const problems = draftProblems(draft, input)
  if (problems.length > 0) {
    return { kind: 'refused', reasons: problems }
  }
  if (support.status !== 'supported' || support.effect === null) {
    return { kind: 'observation', reasons: support.reasons }
  }
  if (support.inputRevision !== configurationDigest(parent.current.configuration)) {
    const reason = decisionReason('evidence_from_other_revision', null, support.evidenceIds)
    return { kind: 'observation', reasons: [reason] }
  }
  const { evidenceIds: _cited, ...content } = draft
  const pinned = { ...content, parent: parent.current }
  return {
    kind: 'draft',
    proposal: {
      ...pinned,
      identity: proposalIdentity(pinned),
      trialIdentity: trialIdentity(pinned),
      pattern: support.pattern,
      sources: [toSource(input, draft, support.inputRevision, support.effect)],
      confounders: support.confounders,
      proposer,
      createdAt: now,
      status: 'draft',
      authorization: null,
      dismissal: null,
      links: {
        objectiveDigest:
          draft.change.kind === 'objective' ? searchObjectiveDigest(draft.change.objective) : null,
        operationId: null,
        searchId: null,
        shortlistDigest: null,
        shortlisted: [],
        planDigests: [],
        verdicts: []
      },
      earlierTrials: [],
      history: []
    }
  }
}
