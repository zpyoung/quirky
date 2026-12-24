import type { ExecutionSnapshotStateQuery, ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import { redactDiagnostic } from '../history/usage-cost-rollup'
import { currentReviewVerdict, reviewVerdictDigest } from './gate-member-results'
import type { MemberGateCheckResult, PipelineRunRecord, StageRunState } from '../engine/run-state'

export async function evaluateReviewerGateMembers(
  run: PipelineRunRecord,
  stageState: StageRunState,
  members: readonly ScopeMember[],
  readWorkspaceState: (q: ExecutionSnapshotStateQuery) => Promise<ExecutionSnapshotStateResult>,
  at: string
): Promise<{
  outcome: 'passed' | 'failed' | 'needs-approval'
  results: MemberGateCheckResult[]
  degradedReasons: string[]
  reason: string
}> {
  const results: MemberGateCheckResult[] = []
  const degradedReasons: string[] = []
  const authorSet = new Set(run.authorSessionIds)
  let independenceUnchecked = false

  const push = (
    member: ScopeMember,
    outcome: MemberGateCheckResult['outcome'],
    reason: string,
    diagnostic: string,
    fingerprint: string | null
  ) => {
    results.push({
      memberKey: member.memberKey,
      hostId: member.hostId,
      check: 'reviewer',
      command: null,
      outcome,
      reason,
      diagnostic: redactDiagnostic(diagnostic),
      inputFingerprint: fingerprint,
      attempt: stageState.attempts + 1,
      round: stageState.round,
      reviewVerdictDigest: reviewVerdictDigest(currentReviewVerdict(stageState, member.memberKey)),
      at
    })
  }

  for (const member of members) {
    const verdict = currentReviewVerdict(stageState, member.memberKey)

    if (!verdict) {
      push(
        member,
        'failed',
        'missing_verdict',
        `No reviewer verdict for ${member.memberKey}.`,
        null
      )
      continue
    }
    const session = stageState.sessions.find((s) => s.sessionId === verdict.bySessionId)
    if (authorSet.has(verdict.bySessionId) || session?.taintedAsAuthor) {
      push(
        member,
        'failed',
        'verdict_from_author',
        'Reviewer session authored or modified workspace files and cannot self-approve.',
        verdict.reviewedHeadOid
      )
      continue
    }
    if (verdict.status !== 'pass') {
      push(
        member,
        'failed',
        'reviewer_rejected',
        verdict.summary || 'Reviewer recorded fail verdict.',
        verdict.reviewedHeadOid
      )
      continue
    }

    // #1013: Git members require known reviewed commit, matching current HEAD, and clean tree.
    if (member.kind === 'git') {
      const state = await readWorkspaceState({
        projectKey: run.projectKey,
        workspaceId: member.workspaceId,
        hostId: member.hostId
      })
      if (state.state === 'unavailable') {
        degradedReasons.push(`git-unverifiable:${member.memberKey}`)
        push(member, 'unavailable', state.reason, `Git unreadable: ${state.reason}.`, null)
        continue
      }
      if (state.state !== 'git' || !state.headOid || !verdict.reviewedHeadOid) {
        degradedReasons.push(`missing-head:${member.memberKey}`)
        push(
          member,
          'unavailable',
          'unverifiable_head',
          'Reviewed commit or current HEAD OID is null; cannot verify pass.',
          state.state === 'git' ? state.headOid : null
        )
        continue
      }
      if (state.dirty) {
        push(
          member,
          'failed',
          'workspace_dirty',
          `Workspace has ${state.dirtyPaths.length} uncommitted file(s).`,
          state.headOid
        )
        continue
      }
      if (state.headOid !== verdict.reviewedHeadOid) {
        push(
          member,
          'failed',
          'head_changed_since_review',
          `HEAD (${state.headOid.slice(0, 8)}) changed after review (${verdict.reviewedHeadOid.slice(0, 8)}).`,
          state.headOid
        )
        continue
      }
    } else {
      degradedReasons.push(`folder:${member.memberKey}`)
    }

    if (verdict.relayed) {
      degradedReasons.push(`remote-check:${member.memberKey}`)
    }
    if (verdict.independenceUnchecked) {
      independenceUnchecked = true
    }
    push(
      member,
      'verified',
      verdict.relayed ? 'reviewer_pass_relayed' : 'reviewer_passed',
      verdict.independenceUnchecked
        ? `Reviewer passed (Quirky did not check that the reviewer is a different agent)${verdict.summary ? `: ${verdict.summary}` : '.'}`
        : verdict.summary || 'Independent reviewer passed.',
      verdict.reviewedHeadOid
    )
  }

  if (results.some((r) => r.outcome === 'failed')) {
    return {
      outcome: 'failed',
      results,
      degradedReasons,
      reason: 'One or more members failed reviewer verification.'
    }
  }
  if (results.some((r) => r.outcome === 'unavailable') || degradedReasons.length > 0) {
    return {
      outcome: 'needs-approval',
      results,
      degradedReasons,
      reason: `Reviewer gate requires explicit approval (${degradedReasons.join(', ')}).`
    }
  }
  if (results.length === members.length && results.every((r) => r.outcome === 'verified')) {
    return {
      outcome: 'passed',
      results,
      degradedReasons: [],
      reason: independenceUnchecked
        ? 'All members passed reviewer verification; Quirky did not check that the reviewer is a different agent.'
        : 'All members passed independent reviewer verification.'
    }
  }
  return { outcome: 'failed', results, degradedReasons, reason: 'Incomplete reviewer evidence.' }
}
