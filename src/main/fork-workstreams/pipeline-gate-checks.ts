import type {
  EvidenceGateCheck,
  GateRunIntent,
  MemberGateCheckResult,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import {
  formatOutputTail,
  readGitFileAtHead,
  readUtf8NoFollow,
  resolveMemberRelativeFile,
  runShellCommand,
  type ResolvedLocalWorkspace
} from './pipeline-gate-git'
import { runInBaseTempWorktree, writeOverlayTestFile } from './pipeline-gate-overlay'
import { MAX_LOCKED_TEST_BYTES, sha256Hex } from './pipeline-locked-tests'
import { classifyTestRunnerOutcome } from './pipeline-test-outcome'
import { fileErrorCode } from './workstream-folder'

export type CycleParams = {
  workstreamId: string | null
  memberKey: string
  hostId: string
  workspace: ResolvedLocalWorkspace
  check: EvidenceGateCheck
  command?: string
  testFilePath?: string
  timeoutSeconds: number
  failedTestPattern?: string
  startingCommit?: string
  locked?: { contentsUtf8: string; contentsSha256: string }
  checkWrittenPaths: { path: string; sha256: string }[]
  priorStatus?: StageRunState['status']
  persistGateIntent?: (intent: GateRunIntent | null) => Promise<void>
}

export type CheckStepDeps = {
  getHostedReviewForBranch: (args: {
    repoSelector: string
    branch: string
    force?: boolean
  }) => Promise<HostedReviewInfo | null>
}

async function runDraftPrOpenCheck(
  deps: CheckStepDeps,
  params: CycleParams
): Promise<MemberGateCheckResult> {
  const baseResult = { memberKey: params.memberKey, hostId: params.hostId }
  if (params.workspace.kind === 'folder') {
    return {
      ...baseResult,
      status: 'not-applicable',
      reason: 'folder-workspace',
      summary: 'Draft PR check is not applicable to folder workspaces.',
      outputTail: null
    }
  }
  if (!params.workspace.branch) {
    return {
      ...baseResult,
      status: 'failed',
      summary: 'Member is on a detached HEAD with no branch.',
      outputTail: null
    }
  }
  try {
    const review = await deps.getHostedReviewForBranch({
      repoSelector: params.workspace.repoId,
      branch: params.workspace.branch,
      force: true
    })
    if (review !== null && review.state === 'draft') {
      return {
        ...baseResult,
        status: 'passed',
        summary: `Draft review #${review.number} is open (${review.url}).`,
        outputTail: null
      }
    }
    return {
      ...baseResult,
      status: 'failed',
      summary: review
        ? `Review #${review.number} is ${review.state}, expected draft.`
        : `No open draft PR/MR found for branch ${params.workspace.branch}.`,
      outputTail: null
    }
  } catch (error) {
    return {
      ...baseResult,
      status: 'check-error',
      summary: `Failed to check hosted review: ${error instanceof Error ? error.message : String(error)}`,
      outputTail: null
    }
  }
}

async function runShellOrTestsPassCheck(params: CycleParams): Promise<MemberGateCheckResult> {
  const baseResult = { memberKey: params.memberKey, hostId: params.hostId }
  if (!params.command?.trim()) {
    return {
      ...baseResult,
      status: 'check-error',
      summary: `Missing command for ${params.check} gate.`,
      outputTail: null
    }
  }
  const outcome = await runShellCommand(
    params.command,
    params.workspace.path,
    params.timeoutSeconds
  )
  const outputTail = formatOutputTail(outcome.output)
  if (
    outcome.timedOut ||
    outcome.spawnError ||
    outcome.exitCode === 126 ||
    outcome.exitCode === 127
  ) {
    return {
      ...baseResult,
      status: 'check-error',
      summary: outcome.timedOut
        ? `Gate command timed out after ${params.timeoutSeconds}s.`
        : `Gate command failed to run (exit ${String(outcome.exitCode)}).`,
      outputTail
    }
  }
  if (outcome.exitCode === 0) {
    return {
      ...baseResult,
      status: 'passed',
      summary: 'Gate command passed.',
      outputTail
    }
  }
  return {
    ...baseResult,
    status: 'failed',
    summary: `Gate command failed with exit ${String(outcome.exitCode)}.`,
    outputTail
  }
}

async function runTestFailsNowCheck(params: CycleParams): Promise<MemberGateCheckResult> {
  const baseResult = { memberKey: params.memberKey, hostId: params.hostId }
  if (!params.command?.trim() || !params.testFilePath?.trim()) {
    return {
      ...baseResult,
      status: 'failed',
      summary: 'Reproduction test command and file path must be declared.',
      outputTail: null
    }
  }
  const resolvedTest = await resolveMemberRelativeFile(params.workspace.path, params.testFilePath)
  if (!resolvedTest) {
    return {
      ...baseResult,
      status: 'check-error',
      summary: `Declared test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
      outputTail: null
    }
  }
  const run = await runShellCommand(params.command, params.workspace.path, params.timeoutSeconds)
  const outputTail = formatOutputTail(run.output)
  const classified = classifyTestRunnerOutcome({
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    spawnError: run.spawnError,
    output: run.output,
    failedTestPattern: params.failedTestPattern
  })
  if (classified === 'check-error') {
    return {
      ...baseResult,
      status: 'check-error',
      summary: run.timedOut
        ? `Reproduction test timed out after ${params.timeoutSeconds}s.`
        : 'Reproduction test produced a runner/check error instead of a test failure.',
      outputTail
    }
  }
  if (classified === 'passed') {
    return {
      ...baseResult,
      status: 'failed',
      summary: 'Expected reproduction test to fail, but it passed.',
      outputTail
    }
  }

  const verifiedTestTarget = await resolveMemberRelativeFile(
    params.workspace.path,
    params.testFilePath
  )
  if (!verifiedTestTarget) {
    return {
      ...baseResult,
      status: 'check-error',
      summary: `Declared test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
      outputTail
    }
  }
  let utf8: string
  try {
    utf8 = await readUtf8NoFollow(verifiedTestTarget.absPath)
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') {
      return {
        ...baseResult,
        status: 'failed',
        summary: `Declared test file "${params.testFilePath}" does not exist.`,
        outputTail
      }
    }
    return {
      ...baseResult,
      status: 'check-error',
      summary:
        fileErrorCode(error) === 'ELOOP'
          ? `Declared test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`
          : `Could not read declared test file "${params.testFilePath}".`,
      outputTail
    }
  }
  const byteLength = Buffer.byteLength(utf8, 'utf8')
  if (byteLength > MAX_LOCKED_TEST_BYTES) {
    return {
      ...baseResult,
      status: 'check-error',
      reason: 'test-too-large',
      summary: `Declared test file exceeds ${MAX_LOCKED_TEST_BYTES} bytes.`,
      outputTail
    }
  }
  return {
    ...baseResult,
    status: 'passed',
    summary: 'Reproduction test failed as expected and was captured.',
    outputTail,
    lockedContents: { utf8, sha256: sha256Hex(utf8) }
  }
}

async function runFailsAtBasePassesNowCheck(args: {
  params: CycleParams
  tempWorktreePath: string | null
  persistOverlay: (overlay: { memberKey: string; path: string }) => Promise<void>
}): Promise<MemberGateCheckResult> {
  const { params, tempWorktreePath, persistOverlay } = args
  const baseResult = { memberKey: params.memberKey, hostId: params.hostId }

  if (params.workspace.kind === 'folder') {
    return {
      ...baseResult,
      status: 'not-applicable',
      reason: 'folder-workspace',
      summary: 'fails-at-base-passes-now is not applicable to folder workspaces.',
      outputTail: null
    }
  }
  if (!params.command?.trim() || !params.testFilePath?.trim()) {
    return {
      ...baseResult,
      status: 'failed',
      summary: 'No reproduction test command and file path available.',
      outputTail: null
    }
  }
  if (!params.startingCommit || !tempWorktreePath) {
    return {
      ...baseResult,
      status: 'check-error',
      summary: 'Missing startingCommit for base-commit verification.',
      outputTail: null
    }
  }
  const resolvedTest = await resolveMemberRelativeFile(params.workspace.path, params.testFilePath)
  if (!resolvedTest) {
    return {
      ...baseResult,
      status: 'check-error',
      summary: `Test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
      outputTail: null
    }
  }

  let lockedUtf8: string
  let lockedSha: string
  if (params.locked) {
    if (sha256Hex(params.locked.contentsUtf8) !== params.locked.contentsSha256) {
      return {
        ...baseResult,
        status: 'check-error',
        reason: 'locked-test-corrupt',
        summary: 'Locked reproduction test failed sha256 verification.',
        outputTail: null
      }
    }
    lockedUtf8 = params.locked.contentsUtf8
    lockedSha = params.locked.contentsSha256
  } else {
    const atHead = await readGitFileAtHead(params.workspace.path, resolvedTest.gitRelPath)
    if (atHead === null) {
      return {
        ...baseResult,
        status: 'failed',
        summary: `Declared test file "${params.testFilePath}" is not committed at HEAD.`,
        outputTail: null
      }
    }
    if (Buffer.byteLength(atHead, 'utf8') > MAX_LOCKED_TEST_BYTES) {
      return {
        ...baseResult,
        status: 'check-error',
        reason: 'test-too-large',
        summary: `Declared test file exceeds ${MAX_LOCKED_TEST_BYTES} bytes.`,
        outputTail: null
      }
    }
    lockedUtf8 = atHead
    lockedSha = sha256Hex(atHead)
  }

  const baseWorktreeResult = await runInBaseTempWorktree({
    memberPath: params.workspace.path,
    tempWorktreePath,
    startingCommit: params.startingCommit,
    gitRelPath: resolvedTest.gitRelPath,
    testFilePath: params.testFilePath,
    lockedUtf8,
    command: params.command,
    timeoutSeconds: params.timeoutSeconds
  })
  if (!baseWorktreeResult.ok) {
    return {
      ...baseResult,
      status: 'check-error',
      summary: baseWorktreeResult.summary,
      outputTail: null
    }
  }

  const baseRun = baseWorktreeResult.outcome
  const baseTail = formatOutputTail(baseRun.output)
  const baseOutcome = classifyTestRunnerOutcome({
    exitCode: baseRun.exitCode,
    timedOut: baseRun.timedOut,
    spawnError: baseRun.spawnError,
    output: baseRun.output,
    failedTestPattern: params.failedTestPattern
  })
  if (baseOutcome === 'check-error') {
    return {
      ...baseResult,
      status: 'check-error',
      summary: baseRun.timedOut
        ? `Base-commit test timed out after ${params.timeoutSeconds}s.`
        : 'Base-commit test produced a runner/check error instead of a test failure.',
      outputTail: baseTail
    }
  }
  if (baseOutcome === 'passed') {
    return {
      ...baseResult,
      status: 'failed',
      summary: 'Expected reproduction test to fail at startingCommit, but it passed.',
      outputTail: baseTail
    }
  }

  const committedAtHead = await readGitFileAtHead(params.workspace.path, resolvedTest.gitRelPath)
  const committedSha = committedAtHead !== null ? sha256Hex(committedAtHead) : null
  const reproTestModifiedByFix = committedSha !== lockedSha

  if (reproTestModifiedByFix) {
    const overlayResult = await writeOverlayTestFile({
      memberPath: params.workspace.path,
      memberKey: params.memberKey,
      gitRelPath: resolvedTest.gitRelPath,
      testFilePath: params.testFilePath,
      lockedUtf8,
      persistOverlay
    })
    if (!overlayResult.ok) {
      return {
        ...baseResult,
        status: 'check-error',
        summary: overlayResult.summary,
        outputTail: null
      }
    }
  }

  const latestRun = await runShellCommand(
    params.command,
    params.workspace.path,
    params.timeoutSeconds
  )
  const latestTail = formatOutputTail(latestRun.output)
  const latestOutcome = classifyTestRunnerOutcome({
    exitCode: latestRun.exitCode,
    timedOut: latestRun.timedOut,
    spawnError: latestRun.spawnError,
    output: latestRun.output,
    failedTestPattern: params.failedTestPattern
  })

  if (latestOutcome === 'check-error') {
    return {
      ...baseResult,
      status: 'check-error',
      summary: latestRun.timedOut
        ? `Latest-commit test timed out after ${params.timeoutSeconds}s.`
        : 'Latest-commit test produced a runner/check error.',
      outputTail: latestTail,
      ...(reproTestModifiedByFix ? { reproTestModifiedByFix: true } : {})
    }
  }
  if (latestOutcome === 'test-failed') {
    return {
      ...baseResult,
      status: 'failed',
      summary: 'Reproduction test still fails at latest commit.',
      outputTail: latestTail,
      ...(reproTestModifiedByFix ? { reproTestModifiedByFix: true } : {})
    }
  }
  return {
    ...baseResult,
    status: 'passed',
    summary: 'Reproduction test failed at base commit and passed at latest commit.',
    outputTail: latestTail,
    ...(reproTestModifiedByFix ? { reproTestModifiedByFix: true } : {})
  }
}

export async function runCheckStep(args: {
  deps: CheckStepDeps
  params: CycleParams
  tempWorktreePath: string | null
  persistOverlay: (overlay: { memberKey: string; path: string }) => Promise<void>
}): Promise<MemberGateCheckResult> {
  switch (args.params.check) {
    case 'draft-pr-open':
      return runDraftPrOpenCheck(args.deps, args.params)
    case 'tests-pass':
    case 'shell':
      return runShellOrTestsPassCheck(args.params)
    case 'test-fails-now':
      return runTestFailsNowCheck(args.params)
    case 'fails-at-base-passes-now':
      return runFailsAtBasePassesNowCheck({
        params: args.params,
        tempWorktreePath: args.tempWorktreePath,
        persistOverlay: args.persistOverlay
      })
  }
}
