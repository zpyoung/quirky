import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import {
  STARTED_LATER_SKIP_REASON,
  type MemberGateCheckResult,
  type PipelineRunRecord,
  type StageRunState
} from '../engine/run-state'
import type { GateExecutionPorts } from './gate-evaluator'
import { makeResult } from './gate-member-results'

export type DraftPrMemberResult = {
  result: MemberGateCheckResult
  degradedReason?: string
  prUrl?: string
}

/** A late start can sit on work committed before the run, so its starting commit proves nothing. */
function runDidEarlierWork(run: PipelineRunRecord, stage: PipelineStage): boolean {
  const index = run.definition.stages.findIndex((s) => s.id === stage.id)
  const earlier = run.definition.stages.slice(0, index).map((s) => run.stages[s.id]!)
  return (
    earlier.some((s) => s.status === 'passed') &&
    !earlier.some((s) => s.skipReason === STARTED_LATER_SKIP_REASON)
  )
}

// the host's review cache keeps a found review this long.
const REVIEW_CACHE_MS = 60_000

/** A head mismatch counts only once the pull request's head has outlasted the cache. */
export function isUnconfirmedHeadMismatch(
  history: readonly MemberGateCheckResult[],
  result: MemberGateCheckResult
): boolean {
  return (
    result.reason === 'review_head_mismatch' &&
    !history.some(
      (earlier) =>
        earlier.reason === result.reason &&
        earlier.memberKey === result.memberKey &&
        earlier.inputFingerprint === result.inputFingerprint &&
        Date.parse(result.at) - Date.parse(earlier.at) > REVIEW_CACHE_MS
    )
  )
}

export async function evaluateDraftPrMember(
  run: PipelineRunRecord,
  stage: PipelineStage,
  stageState: StageRunState,
  member: ScopeMember,
  ports: GateExecutionPorts,
  at: string
): Promise<DraftPrMemberResult> {
  const record = (
    outcome: MemberGateCheckResult['outcome'],
    reason: string,
    diagnostic: string,
    fingerprint: string | null
  ) =>
    makeResult(
      member,
      'draft-pr-open',
      null,
      outcome,
      reason,
      diagnostic,
      fingerprint,
      stageState,
      at
    )
  const unavailable = (
    degraded: string,
    reason: string,
    diagnostic: string,
    fingerprint: string | null = null
  ): DraftPrMemberResult => ({
    result: record('unavailable', reason, diagnostic, fingerprint),
    degradedReason: `${degraded}:${member.memberKey}`
  })

  if (member.kind === 'folder' || !member.repoId || !ports.inspectRepository) {
    return unavailable(
      'folder-or-unsupported',
      member.kind === 'folder' ? 'folder_workspace' : 'repository_review_unavailable',
      'Draft PR verification is unavailable on folder or unmapped workspaces.'
    )
  }
  const state = await ports.readWorkspaceState({
    projectKey: run.projectKey,
    workspaceId: member.workspaceId,
    hostId: member.hostId
  })
  if (state.state !== 'git' || !state.branch) {
    return unavailable(
      'git-unverifiable',
      'git_unreadable',
      'Cannot read Git branch for draft PR verification.'
    )
  }
  const review = await ports
    .inspectRepository({
      projectKey: run.projectKey,
      repoId: member.repoId,
      kind: 'review',
      branch: state.branch,
      headCommit: state.headOid,
      ...(ports.supportsScopeExecution && run.lease
        ? {
            scope: {
              workspaceId: member.workspaceId,
              hostId: member.hostId,
              scope: {
                runId: run.runId,
                scopeId: run.scopeId,
                leaseId: run.lease.leaseId,
                token: run.lease.token
              }
            }
          }
        : {})
    })
    .catch(() => null)
  if (!review) {
    return unavailable(
      'review-unavailable',
      'repository_review_unavailable',
      'Cannot inspect the review for this workspace; refresh its grants and run lease, then retry.'
    )
  }
  if (review.state === 'draft' || review.state === 'open') {
    // retryable, since the host caches a found review and can answer from before a push.
    if (review.headSha && state.headOid && review.headSha !== state.headOid) {
      return {
        result: record(
          'check-error',
          'review_head_mismatch',
          `Quirky read the pull request at ${review.headSha.slice(0, 8)}, but the workspace is at ${state.headOid.slice(0, 8)}. That read can be up to a minute old. Push any unpushed commits, or update the workspace if the pull request is ahead, then retry.`,
          review.headSha
        )
      }
    }
    const root =
      review.identity.provider === 'github'
        ? `https://github.com/${review.identity.repo}/pull`
        : `https://gitlab.com/${review.identity.repo}/-/merge_requests`
    return {
      result: {
        ...record(
          'verified',
          'draft_pr_found',
          `${review.state} review #${review.identity.number} verified.`,
          review.headSha
        ),
        review: review.identity
      },
      prUrl: `${root}/${review.identity.number}`
    }
  }
  if (review.state === 'unknown') {
    return unavailable(
      'review-unknown',
      'review_state_unknown',
      `Could not tell whether branch ${state.branch} has a pull request.`,
      state.headOid
    )
  }
  const unchanged =
    state.dirty === false &&
    state.headOid !== null &&
    state.headOid === stageState.startingCommitByMember[member.memberKey]
  if (review.state === 'none' && unchanged) {
    // a required stage never skips itself, and without earlier work nothing shows it is done.
    const didWork = runDidEarlierWork(run, stage)
    if (stage.required || !didWork) {
      return unavailable(
        'no-changes',
        'no_changes',
        didWork
          ? 'Nothing changed since the run started, so there is no pull request to check.'
          : 'There is no pull request, and this run did no earlier work that shows none is needed.',
        state.headOid
      )
    }
    return {
      result: record(
        'skipped',
        'no_changes',
        'Nothing changed since the run started.',
        state.headOid
      )
    }
  }
  return {
    result: record(
      'failed',
      `review_${review.state}`,
      `Expected open or draft PR for branch ${state.branch}, found ${review.state}.`,
      state.headOid
    )
  }
}
