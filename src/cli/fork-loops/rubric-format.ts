import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import { VERSION_COMPARISON_TEXT } from '../../shared/fork-loops/adaptive-version-comparison'
import { formatDollars } from '../../shared/fork-loops/loop-dollars'
import {
  missingArtifacts,
  rubricReason,
  type LoopRubricArtifactView,
  type LoopRubricJudgmentView,
  type LoopVersionComparisonView,
  type RubricReasonCode,
  type UnusableReason
} from '../../shared/fork-loops/loop-rubric-judgment'
import type { PairwisePreference } from '../../shared/fork-loops/rubric-pairwise'

const REASON_TEXT: Record<RubricReasonCode, (name: string) => string> = {
  mandatory_failed: (name) => `${name} did not pass`,
  mandatory_unknown: (name) => `${name} could not be judged`,
  constraint_failed: (name) => `the constraint ${name} failed`,
  constraint_unknown: (name) => `the constraint ${name} was not measured`,
  scored_below_minimum: () => 'too few of the criteria that count passed',
  scored_minimum_unknown: () => 'too few of the criteria that count could be judged',
  other: () => 'the rubric could not be used'
}

const ARTIFACT_TEXT: Record<LoopRubricArtifactView['kind'], string> = {
  text: 'a file',
  diff: 'the changes',
  'test-report': 'output of the checks',
  screenshot: 'a screenshot'
}

function artifactName({ kind, path }: Pick<LoopRubricArtifactView, 'kind' | 'path'>): string {
  return path ?? ARTIFACT_TEXT[kind]
}

const UNUSABLE_TEXT: Record<UnusableReason, string | null> = {
  'not-a-picture': 'not a PNG, JPEG or WebP picture',
  other: null,
  'too-large': 'too large',
  unreadable: 'damaged or unreadable'
}

function formatCriterion(
  criterion: LoopRubricJudgmentView['criteria'][number],
  artifacts: readonly LoopRubricArtifactView[]
): string[] {
  const { name, status, role, score, rationale, evidence } = criterion
  const read = artifacts.filter(({ id }) => evidence.includes(id)).map(artifactName)
  const { absent, unusable } = missingArtifacts(criterion, artifacts)
  const ofNoUse = unusable.map((artifact) => {
    const reason = UNUSABLE_TEXT[artifact.reason]
    return `${artifactName(artifact)}${reason ? ` (${reason})` : ''}`
  })
  return [
    `    ${status}  ${name}${role === 'scored' && score !== null ? `  score ${score}` : ''}`,
    ...(rationale ? [`      ${rationale}`] : []),
    ...(read.length > 0 ? [`      Read: ${read.join(', ')}`] : []),
    ...(absent.length > 0 ? [`      Missing: ${absent.map(artifactName).join(', ')}`] : []),
    ...(ofNoUse.length > 0 ? [`      Could not be used: ${ofNoUse.join(', ')}`] : [])
  ]
}

const PREFERENCE_TEXT: Record<PairwisePreference, string> = {
  candidate: 'this version',
  incumbent: 'the earlier version',
  tie: 'no difference',
  disagreement: 'the answer changed with the order',
  unknown: 'could not judge'
}

const COMPARISON_REASON_TEXT: Record<LoopVersionComparisonView['reason'], string | null> = {
  requirements: null,
  optional_preferences: null,
  candidate_failed_requirements: 'this version failed the rubric',
  candidate_not_verified: 'this version could not be judged against the rubric',
  incumbent_failed_requirements: 'the earlier version failed the rubric',
  incumbent_not_verified: 'the earlier version could not be judged against the rubric'
}

function formatComparison(comparison: LoopVersionComparisonView): string[] {
  const { incumbent, result, reason, criteria } = comparison
  const because = COMPARISON_REASON_TEXT[reason]
  const against = incumbent ? `iteration ${incumbent.n}` : 'where the loop started'
  return [
    `    Compared with ${against}: ${VERSION_COMPARISON_TEXT[result]}${because ? ` (${because})` : ''}`,
    ...criteria.flatMap(({ name, preferred, rationales }) => [
      `      ${name}: ${PREFERENCE_TEXT[preferred]}`,
      // the reviewer writes "the first" and "the second", so each reason says which one that was
      ...(rationales.newerFirst
        ? [`        With this version first: ${rationales.newerFirst}`]
        : []),
      ...(rationales.olderFirst
        ? [`        With the earlier version first: ${rationales.olderFirst}`]
        : [])
    ])
  ]
}

function formatCalls({ count, costUsd, unmeasured }: LoopRubricJudgmentView['calls']): string {
  const cost =
    costUsd === null
      ? 'cost not measured'
      : `${unmeasured > 0 ? 'at least ' : ''}${formatDollars(costUsd)}`
  return `${count} model call${count === 1 ? '' : 's'}, ${cost}`
}

/** Who judged, by which criteria and evidence, and why the result came out as it did. */
export function formatRubricJudgment(
  judgment: LoopRubricJudgmentView,
  adaptive: AdaptiveLoopConfig | undefined
): string[] {
  const { outcome, reasons, criteria, artifacts, assessor, calls, comparison } = judgment
  const { rubricRevision, promptVersion, missedPictures } = judgment
  const because = reasons.map((reason) => {
    const { code, name } = rubricReason(reason, judgment, adaptive)
    return REASON_TEXT[code](name)
  })
  return [
    `  Rubric: ${outcome}`,
    ...(because.length > 0 ? [`    Because: ${because.join('; ')}`] : []),
    ...(missedPictures
      ? ['    An answer was dropped, because the judge did not get to see every picture']
      : []),
    ...criteria.flatMap((criterion) => formatCriterion(criterion, artifacts)),
    ...(comparison ? formatComparison(comparison) : []),
    `    Judged by ${assessor.model ?? assessor.binary}, rubric version ${rubricRevision}${promptVersion === undefined ? '' : `, judge prompt version ${promptVersion}`}: ${formatCalls(calls)}`
  ]
}
