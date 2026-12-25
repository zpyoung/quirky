import { canRetry, type EvidenceGroup, type ScopeEvidence } from './adaptive-evidence-groups'
import { OBJECTIVE_COMPARISON_ID } from './adaptive-objective'
import type { ProgressVerdict } from './adaptive-observation'
import type { PairwiseOutcome } from './rubric-pairwise'

/** Which two versions to put side by side; the newer one is the workspace as it is. */
export type VersionComparison = {
  incumbent: { iteration: EvidenceGroup['iteration']; input: string }
  /** Where the work started, which both versions' changes are read against. */
  baseline: string
}

/** For the CLI and the host's reasons; the UI translates the result. */
export const VERSION_COMPARISON_TEXT: Record<PairwiseOutcome, string> = {
  candidate: 'the newer one is better',
  incumbent: 'the earlier one is better',
  tie: 'neither is better',
  mixed: 'each is better in part',
  inconclusive: 'no clear preference between them'
}

/** Files which version a result was measured against, so it never counts against another one. */
export function incumbentEvidence(input: string): string {
  return `incumbent:${input}`
}

/** What a comparison of `group` with `incumbent` found; null when none has been measured. */
export function comparisonResult(
  group: EvidenceGroup,
  incumbent: EvidenceGroup
): PairwiseOutcome | null {
  if (group.input === null || incumbent.input === null) {
    return null
  }
  const mark = incumbentEvidence(incumbent.input)
  const value = group.observations.findLast(
    ({ signalId, value: seen, evidence }) =>
      signalId === OBJECTIVE_COMPARISON_ID && seen.kind === 'comparison' && evidence.includes(mark)
  )?.value
  return value?.kind === 'comparison' ? value.result : null
}

/** A preference counts only where the metric found no difference; no answer changes nothing. */
export function preferredVerdict(result: PairwiseOutcome | null): ProgressVerdict {
  return result === 'candidate'
    ? 'progress'
    : result === 'incumbent'
      ? 'regression'
      : 'no-material-change'
}

/** The comparison still worth asking for, or null when it was made or can't be. */
export function pendingComparison(
  evidence: ScopeEvidence,
  incumbent: EvidenceGroup | null,
  baseline: EvidenceGroup | null
): VersionComparison | null {
  const { current } = evidence
  if (
    !incumbent ||
    incumbent.input === null ||
    !baseline ||
    baseline.input === null ||
    current.input === null ||
    comparisonResult(current, incumbent) !== null ||
    !canRetry(evidence, OBJECTIVE_COMPARISON_ID)
  ) {
    return null
  }
  return {
    incumbent: { iteration: incumbent.iteration, input: incumbent.input },
    baseline: baseline.input
  }
}

export function describeComparison(
  current: EvidenceGroup,
  incumbent: EvidenceGroup | null
): string[] {
  if (!incumbent) {
    return []
  }
  const result = comparisonResult(current, incumbent)
  const earlier = incumbent.iteration ? `iteration ${incumbent.iteration.n}` : 'the starting point'
  return [`compared with ${earlier}: ${result ? VERSION_COMPARISON_TEXT[result] : 'not judged'}`]
}
