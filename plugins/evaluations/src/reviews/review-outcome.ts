import type { EvaluationWorkspaces } from '../dataset/evaluation-workspaces'
import { MAX_REPORT_BYTES, parseReport } from './review-report'
import type { ReviewEnd, StoredReport, StoredReview } from './review-store'
import type { ReviewProgress } from './reviewer'
import { REPORT_FILE } from './reviewer-brief'

export const incompleteOutcome = (reason: string, durationMs: number | null) => ({
  state: 'incomplete' as const,
  reason,
  report: null,
  durationMs
})

/** What a stopped review comes to. Only a readable report in time completes it. */
export async function reviewOutcome(
  workspaces: EvaluationWorkspaces,
  review: StoredReview,
  progress: ReviewProgress | undefined,
  {
    cutShort,
    isOverdue,
    hasFolder,
    elapsedMs,
    limitMs,
    asksForClaims
  }: {
    cutShort: string | null
    isOverdue: boolean
    hasFolder: boolean
    elapsedMs: number
    limitMs: number
    asksForClaims: boolean
  }
): Promise<Pick<ReviewEnd, 'state' | 'reason' | 'report' | 'durationMs'>> {
  if (!progress) {
    return incompleteOutcome('unverifiable', null)
  }
  if (progress.state === 'running') {
    return incompleteOutcome(cutShort ?? (isOverdue ? 'timed_out' : 'workspace_lost'), elapsedMs)
  }
  const { durationMs } = progress
  if (progress.state === 'incomplete') {
    return incompleteOutcome(progress.reason, durationMs)
  }
  if (durationMs !== null && durationMs > limitMs) {
    return incompleteOutcome('timed_out', durationMs)
  }
  if (!hasFolder) {
    return incompleteOutcome('workspace_lost', durationMs)
  }
  const report = await readReport(workspaces, review, asksForClaims)
  return report && 'findings' in report
    ? { state: 'completed', reason: null, report, durationMs }
    : { ...incompleteOutcome(report ? 'unusable_report' : 'no_report', durationMs), report }
}

async function readReport(
  workspaces: EvaluationWorkspaces,
  { workspaceId, input }: StoredReview,
  asksForClaims: boolean
): Promise<StoredReport | null> {
  const text = await workspaces.readLeftFile(workspaceId ?? '', REPORT_FILE, MAX_REPORT_BYTES)
  if (text === null) {
    return null
  }
  const report = parseReport(text, asksForClaims)
  if ('problem' in report) {
    return report
  }
  const { findings, claims } = report
  const places = findings.flatMap((finding) => [finding, ...finding.evidence])
  const lines = await workspaces.givenLines(
    workspaceId ?? '',
    input?.commit ?? '',
    [...places, ...(claims ?? [])].map(({ path }) => path)
  )
  const exists = ({ path, line }: { path: string; line: number | null }) =>
    (lines.get(path) ?? 0) >= (line ?? 1)
  return {
    findings: findings.map((finding) => ({
      ...finding,
      located: [finding, ...finding.evidence].every(exists)
    })),
    ...(claims && { claims: claims.map((claim) => ({ ...claim, located: exists(claim) })) })
  }
}
