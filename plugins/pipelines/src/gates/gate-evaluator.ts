import type {
  ExecutionSnapshotRunRequest,
  ExecutionSnapshotRunResult,
  ExecutionSnapshotStateQuery,
  ExecutionSnapshotStateResult,
  RepositoryQuery,
  RepositoryResult
} from '@quirky/plugin-sdk'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { sha256Hex } from '../store/pipelines-db'
import type { MemberGateCheckResult, PipelineRunRecord, StageRunState } from '../engine/run-state'
import { evaluateReviewerGateMembers } from './reviewer-gate'
import {
  checkCouldNotRun,
  checkCouldNotRunReason,
  evidenceGateCommand,
  failedCheckOutput,
  FOLDER_CHECK_UNAVAILABLE,
  makeResult
} from './gate-member-results'
import { unresolvedTestCommands } from './member-test-commands'
import { scopeGateExecution } from './scoped-gate-execution'

export type GateExecutionPorts = {
  supportsScopeReads?: true
  supportsScopeExecution?: true
  readWorkspaceState(query: ExecutionSnapshotStateQuery): Promise<ExecutionSnapshotStateResult>
  runSnapshot(request: ExecutionSnapshotRunRequest): Promise<ExecutionSnapshotRunResult>
  inspectRepository?: (query: RepositoryQuery) => Promise<RepositoryResult>
  nowIso?: () => string
}

/** Names a member inside a snapshot operation id, which the host caps at a 128-character token. */
function snapshotOperationMember(memberKey: string): string {
  // attached members get keys like "attached:0:<repo uuid>::/Users/.../worktree", too long and with slashes.
  return /^[A-Za-z0-9:._-]{1,32}$/.test(memberKey)
    ? memberKey
    : `m${sha256Hex(memberKey).slice(0, 16)}`
}

export type GateEvaluationSummary = {
  outcome: 'passed' | 'failed' | 'needs-approval' | 'check-error'
  results: MemberGateCheckResult[]
  degradedReasons: string[]
  reason: string
  prUrl?: string | null
}

/**
 * Evaluates stage verification gates with strict invariants:
 * - #1010: all Git checks run via isolated snapshots; sourceChanged invalidates result.
 * - #1011: positive evidence required per expected member; empty/missing never passes.
 * - #1013: reviewer gates require known reviewed HEAD, matching current HEAD, and confirmed clean tree.
 */
export async function evaluateStageGate(
  run: PipelineRunRecord,
  stage: PipelineStage,
  stageState: StageRunState,
  members: readonly ScopeMember[],
  ports: GateExecutionPorts
): Promise<GateEvaluationSummary> {
  const at = ports.nowIso?.() ?? new Date().toISOString()

  if (stage.gate.kind === 'approval') {
    return {
      outcome: 'needs-approval',
      results: [],
      degradedReasons: [],
      reason: 'Stage requires explicit owner approval.'
    }
  }

  if (stage.gate.kind === 'orchestrator') {
    return {
      outcome: 'passed',
      results: [],
      degradedReasons: [],
      reason: 'Orchestrator gate satisfied.'
    }
  }

  // #1011: zero expected members can NEVER silently pass evidence or reviewer gates.
  if (members.length === 0) {
    return {
      outcome: stage.required ? 'failed' : 'needs-approval',
      results: [],
      degradedReasons: ['no-members'],
      reason: 'No scope members were available to produce positive verification evidence.'
    }
  }

  const scopedPorts = scopeGateExecution(run, ports)
  if (stage.gate.kind === 'reviewer') {
    return evaluateReviewerGateMembers(run, stageState, members, scopedPorts.readWorkspaceState, at)
  }

  return evaluateEvidenceGate(run, stage, stageState, members, scopedPorts, at)
}

async function evaluateEvidenceGate(
  run: PipelineRunRecord,
  stage: PipelineStage,
  stageState: StageRunState,
  members: readonly ScopeMember[],
  ports: GateExecutionPorts,
  at: string
): Promise<GateEvaluationSummary> {
  if (stage.gate.kind !== 'evidence') {
    return { outcome: 'failed', results: [], degradedReasons: [], reason: 'Invalid gate kind' }
  }
  const gate = stage.gate
  const unresolved = unresolvedTestCommands(stage, stageState, members, at)
  if (unresolved) {
    return unresolved
  }
  const results: MemberGateCheckResult[] = []
  const degradedReasons: string[] = []
  let prUrl: string | null = null

  // #1011: Validate declared reproduction test and locked fix test before dispatch.
  if (gate.check === 'test-fails-now' && !stageState.declaredTest) {
    return {
      outcome: 'failed',
      results: members.map((m) =>
        makeResult(
          m,
          gate.check,
          null,
          'failed',
          'missing_declared_test',
          'Stage requires a declared reproduction test command and testFilePath before verification.',
          null,
          stageState,
          at
        )
      ),
      degradedReasons: [],
      reason: 'Missing declared reproduction test.'
    }
  }

  if (gate.check === 'fails-at-base-passes-now' && !stageState.lockedTest) {
    return {
      outcome: 'failed',
      results: members.map((m) =>
        makeResult(
          m,
          gate.check,
          null,
          'failed',
          'missing_locked_test',
          'Stage requires a locked reproduction test from an earlier stage.',
          null,
          stageState,
          at
        )
      ),
      degradedReasons: [],
      reason: 'Missing locked reproduction test.'
    }
  }

  for (const member of members) {
    if (gate.check === 'draft-pr-open') {
      if (member.kind === 'folder' || !member.repoId || !ports.inspectRepository) {
        degradedReasons.push(`folder-or-unsupported:${member.memberKey}`)
        results.push(
          makeResult(
            member,
            gate.check,
            null,
            'unavailable',
            member.kind === 'folder' ? 'folder_workspace' : 'repository_review_unavailable',
            'Draft PR verification is unavailable on folder or unmapped workspaces.',
            null,
            stageState,
            at
          )
        )
        continue
      }
      const state = await ports.readWorkspaceState({
        projectKey: run.projectKey,
        workspaceId: member.workspaceId,
        hostId: member.hostId
      })
      if (state.state !== 'git' || !state.branch) {
        degradedReasons.push(`git-unverifiable:${member.memberKey}`)
        results.push(
          makeResult(
            member,
            gate.check,
            null,
            'unavailable',
            'git_unreadable',
            'Cannot read Git branch for draft PR verification.',
            null,
            stageState,
            at
          )
        )
        continue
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
        degradedReasons.push(`review-unavailable:${member.memberKey}`)
        results.push(
          makeResult(
            member,
            gate.check,
            null,
            'unavailable',
            'repository_review_unavailable',
            'Cannot inspect the review for this workspace; refresh its grants and run lease, then retry.',
            null,
            stageState,
            at
          )
        )
        continue
      }
      if (review.state === 'draft' || review.state === 'open') {
        prUrl = `https://${review.identity.provider === 'github' ? 'github.com' : 'gitlab.com'}/${review.identity.repo}/pull/${review.identity.number}`
        results.push({
          ...makeResult(
            member,
            gate.check,
            null,
            'verified',
            'draft_pr_found',
            `${review.state} review #${review.identity.number} verified.`,
            review.headSha,
            stageState,
            at
          ),
          review: review.identity
        })
      } else {
        results.push(
          makeResult(
            member,
            gate.check,
            null,
            'failed',
            `review_${review.state}`,
            `Expected open or draft PR for branch ${state.branch}, found ${review.state}.`,
            state.headOid,
            stageState,
            at
          )
        )
      }
      continue
    }

    if (member.kind === 'folder') {
      degradedReasons.push(`folder:${member.memberKey}`)
      results.push(
        makeResult(
          member,
          gate.check,
          gate.command ? { command: gate.command, cwd: null } : null,
          'unavailable',
          'folder_workspace',
          FOLDER_CHECK_UNAVAILABLE,
          null,
          stageState,
          at
        )
      )
      continue
    }

    const command = evidenceGateCommand(gate, stageState, member.memberKey)

    if (!command.command.trim()) {
      results.push(
        makeResult(
          member,
          gate.check,
          null,
          'check-error',
          'missing_command',
          'No check command configured for evidence gate.',
          null,
          stageState,
          at
        )
      )
      continue
    }

    const snapshotCommand = {
      command: command.command,
      ...(command.cwd ? { cwdRelative: command.cwd } : {})
    }

    // Base check for fails-at-base-passes-now using isolated baseRef snapshot + locked test overlay.
    if (gate.check === 'fails-at-base-passes-now') {
      const baseRef =
        stageState.startingCommitByMember[member.memberKey] ?? stageState.lockedTest!.commitOid
      const baseRun = await ports.runSnapshot({
        operationId: `${run.runId}_${stage.id}_base_${stageState.attempts + 1}_${snapshotOperationMember(member.memberKey)}`,
        projectKey: run.projectKey,
        workspaceId: member.workspaceId,
        hostId: member.hostId,
        baseRef,
        overlays: [
          {
            relativePath: stageState.lockedTest!.testFilePath,
            content: stageState.lockedTest!.contents
          }
        ],
        ...snapshotCommand,
        timeoutSeconds: gate.timeoutSeconds
      })
      if (baseRun.status === 'unavailable') {
        degradedReasons.push(`${baseRun.reason}:${member.memberKey}`)
        results.push(
          makeResult(
            member,
            gate.check,
            command,
            'unavailable',
            baseRun.reason,
            `Base snapshot unavailable: ${baseRun.reason}.`,
            baseRef,
            stageState,
            at
          )
        )
        continue
      }
      if (baseRun.timedOut || baseRun.exitCode === 0 || baseRun.exitCode === null) {
        results.push(
          makeResult(
            member,
            gate.check,
            command,
            'failed',
            'test_did_not_fail_at_base',
            `Expected locked test to fail at base ${baseRef.slice(0, 8)} (exit ${String(baseRun.exitCode)}).`,
            baseRef,
            stageState,
            at
          )
        )
        continue
      }
    }

    // Current snapshot check (with locked-test overlay when fix check runs).
    const currentRun = await ports.runSnapshot({
      operationId: `${run.runId}_${stage.id}_now_${stageState.attempts + 1}_${snapshotOperationMember(member.memberKey)}`,
      projectKey: run.projectKey,
      workspaceId: member.workspaceId,
      hostId: member.hostId,
      overlays:
        gate.check === 'fails-at-base-passes-now' && stageState.lockedTest
          ? [
              {
                relativePath: stageState.lockedTest.testFilePath,
                content: stageState.lockedTest.contents
              }
            ]
          : undefined,
      ...snapshotCommand,
      timeoutSeconds: gate.timeoutSeconds
    })

    if (currentRun.status === 'unavailable') {
      degradedReasons.push(`${currentRun.reason}:${member.memberKey}`)
      results.push(
        makeResult(
          member,
          gate.check,
          command,
          'unavailable',
          currentRun.reason,
          `Snapshot execution unavailable: ${currentRun.reason}.`,
          null,
          stageState,
          at
        )
      )
      continue
    }

    // #1010: Concurrent source changes invalidate the check result without touching user files.
    if (currentRun.sourceChanged) {
      results.push(
        makeResult(
          member,
          gate.check,
          command,
          'check-error',
          'member_changed',
          'Source workspace changed while isolated check ran; discarded stale result.',
          currentRun.headAfter,
          stageState,
          at
        )
      )
      continue
    }

    if (currentRun.timedOut || currentRun.exitCode === null) {
      results.push(
        makeResult(
          member,
          gate.check,
          command,
          'check-error',
          currentRun.timedOut ? 'timeout' : 'spawn_error',
          failedCheckOutput(currentRun) || 'Check timed out or failed to execute.',
          currentRun.headBefore,
          stageState,
          at
        )
      )
      continue
    }

    const output = `${currentRun.stdout}\n${currentRun.stderr}`
    if (
      (gate.check === 'tests-pass' || gate.check === 'shell') &&
      currentRun.exitCode !== 0 &&
      checkCouldNotRun(currentRun.exitCode, output)
    ) {
      degradedReasons.push(`check_cannot_run:${member.memberKey}`)
      results.push(
        makeResult(
          member,
          gate.check,
          command,
          'unavailable',
          'check_cannot_run',
          currentRun.stderr || currentRun.stdout || `exit ${currentRun.exitCode}`,
          currentRun.headBefore,
          stageState,
          at
        )
      )
      continue
    }

    const expectedFail = gate.check === 'test-fails-now'
    const patternOk = !gate.failedTestPattern || new RegExp(gate.failedTestPattern).test(output)
    const ok = expectedFail ? currentRun.exitCode !== 0 && patternOk : currentRun.exitCode === 0

    results.push(
      makeResult(
        member,
        gate.check,
        command,
        ok ? 'verified' : 'failed',
        ok ? 'check_verified' : expectedFail ? 'test_passed_unexpectedly' : 'check_failed',
        (ok ? currentRun.stderr || currentRun.stdout : failedCheckOutput(currentRun)) ||
          `exit ${currentRun.exitCode}`,
        currentRun.headBefore,
        stageState,
        at
      )
    )
  }

  if (results.some((r) => r.outcome === 'check-error')) {
    return {
      outcome: 'check-error',
      results,
      degradedReasons,
      reason: 'Check execution encountered an error or concurrent workspace edit.'
    }
  }
  if (results.some((r) => r.outcome === 'failed')) {
    return {
      outcome: 'failed',
      results,
      degradedReasons,
      reason: 'One or more members failed evidence verification.'
    }
  }
  if (results.some((r) => r.outcome === 'unavailable')) {
    return {
      outcome: 'needs-approval',
      results,
      degradedReasons,
      reason: results.some((r) => r.reason === 'check_cannot_run')
        ? checkCouldNotRunReason(members, results)
        : `Verification unavailable (${degradedReasons.join(', ')}); explicit approval required.`
    }
  }
  if (results.length === members.length && results.every((r) => r.outcome === 'verified')) {
    return {
      outcome: 'passed',
      results,
      degradedReasons: [],
      reason: 'Positive evidence verified for all expected members.',
      prUrl
    }
  }
  return {
    outcome: 'failed',
    results,
    degradedReasons,
    reason: 'Incomplete evidence results.'
  }
}
