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
import { declaredTestProblem } from './declared-test'
import { evaluateDraftPrMember } from './draft-pr-member-result'
import { gateExpectedMembers } from './gate-expected-members'
import { reproductionWaivedWithoutTest } from './locked-test'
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
  /** Set when a passing gate found nothing to check, so the stage is skipped. */
  skipReason?: string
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

  const problem =
    gate.check === 'test-fails-now' && stageState.declaredTest
      ? declaredTestProblem(
          stageState.declaredTest,
          members.map((member) => member.memberKey)
        )
      : null
  if (problem) {
    return {
      outcome: 'failed',
      results: members.map((m) =>
        makeResult(
          m,
          gate.check,
          null,
          'failed',
          'invalid_declared_test',
          problem,
          null,
          stageState,
          at
        )
      ),
      degradedReasons: [],
      reason: problem
    }
  }

  if (gate.check === 'fails-at-base-passes-now' && !stageState.lockedTest) {
    if (reproductionWaivedWithoutTest(run, stage)) {
      const reason =
        'The reproduction was approved or skipped without a test to lock, so the fix cannot be checked.'
      return {
        outcome: 'needs-approval',
        results: members.map((m) =>
          makeResult(
            m,
            gate.check,
            null,
            'unavailable',
            'missing_locked_test',
            reason,
            null,
            stageState,
            at
          )
        ),
        degradedReasons: ['missing-locked-test'],
        reason
      }
    }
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

  const expected = gateExpectedMembers(stage, stageState, members)
  for (const member of expected) {
    if (gate.check === 'draft-pr-open') {
      const review = await evaluateDraftPrMember(run, stage, stageState, member, ports, at)
      results.push(review.result)
      if (review.degradedReason) {
        degradedReasons.push(review.degradedReason)
      }
      prUrl = review.prUrl ?? prUrl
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

    const testGate = gate.check === 'test-fails-now' || gate.check === 'fails-at-base-passes-now'
    // for these a failing command proves something, so one that never ran must not count.
    const neverRan = (exitCode: number, output: string) =>
      testGate && exitCode !== 0 && (exitCode === 126 || checkCouldNotRun(exitCode, output))

    // an older declaration has no contents, so there is nothing to lock for the fix.
    if (gate.check === 'test-fails-now' && stageState.declaredTest?.contents === undefined) {
      degradedReasons.push(`test-contents-missing:${member.memberKey}`)
      results.push(
        makeResult(
          member,
          gate.check,
          command,
          'unavailable',
          'test_contents_missing',
          'The declaration has no test file contents. Send them as declaredTest.contents.',
          null,
          stageState,
          at
        )
      )
      continue
    }
    const test = gate.check === 'test-fails-now' ? stageState.declaredTest : stageState.lockedTest
    const overlays =
      testGate && test?.contents !== undefined
        ? [{ relativePath: test.testFilePath, content: test.contents }]
        : undefined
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
        overlays,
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
      const baseOutput = `${baseRun.stdout}\n${baseRun.stderr}`
      const baseError = baseRun.timedOut
        ? 'timeout'
        : baseRun.exitCode === null
          ? 'spawn_error'
          : neverRan(baseRun.exitCode, baseOutput)
            ? 'check_cannot_run'
            : null
      if (baseError) {
        results.push(
          makeResult(
            member,
            gate.check,
            command,
            'check-error',
            baseError,
            baseRun.stderr ||
              baseRun.stdout ||
              `The check at base ${baseRef.slice(0, 8)} did not run.`,
            baseRef,
            stageState,
            at
          )
        )
        continue
      }
      if (baseRun.exitCode === 0) {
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
      overlays,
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
    if (neverRan(currentRun.exitCode, output)) {
      results.push(
        makeResult(
          member,
          gate.check,
          command,
          'check-error',
          'check_cannot_run',
          currentRun.stderr || currentRun.stdout || `exit ${currentRun.exitCode}`,
          currentRun.headBefore,
          stageState,
          at
        )
      )
      continue
    }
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
  // #1011: every expected member has a result, and nothing but verified or skipped passes.
  if (
    expected.length > 0 &&
    results.length === expected.length &&
    results.every((r) => r.outcome === 'verified' || r.outcome === 'skipped')
  ) {
    const skipReason = results.every((r) => r.outcome === 'skipped')
      ? 'Nothing changed, so there is no pull request to check.'
      : undefined
    return {
      outcome: 'passed',
      results,
      degradedReasons: [],
      reason: skipReason ?? 'Positive evidence verified for all expected members.',
      prUrl,
      ...(skipReason ? { skipReason } : {})
    }
  }
  return {
    outcome: 'failed',
    results,
    degradedReasons,
    reason: 'Incomplete evidence results.'
  }
}
