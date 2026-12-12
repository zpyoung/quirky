import { readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { parseExecutionHostId } from '../../shared/execution-host'
import {
  WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY,
  WORKSTREAM_PIPELINES_PEER_GATE_V2_CAPABILITY
} from '../../shared/fork-workstreams/pipeline-capability'
import { memberGateCheckResultSchema } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  MemberGateCheckResult,
  PeerGateCheckSpec,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { gitExecFileAsync } from '../git/runner'
import { removeTempWorktree, restoreOverlayFile } from './pipeline-gate-overlay'
import { MAX_LOCKED_TEST_BYTES, sha256Hex, type PipelineLockedTests } from './pipeline-locked-tests'
import { fileErrorCode } from './workstream-folder'

const PEER_CAPABILITY_TIMEOUT_MS = 15_000

const peerGateIntentSchema = z.object({
  workspaceKey: z.string(),
  memberPath: z.string(),
  startedAt: z.string(),
  tempWorktrees: z.array(z.object({ memberKey: z.string(), path: z.string() })),
  overlay: z.object({ memberKey: z.string(), path: z.string() }).nullable()
})

export type PeerGateIntentRecord = z.infer<typeof peerGateIntentSchema>

export type PeerGateHostPort = {
  hasCapability?: (environmentId: string, capability: string) => Promise<boolean>
  callPeer: (
    environmentId: string,
    method: string,
    params: unknown,
    timeoutMs: number
  ) => Promise<unknown>
}

export function peerGateRunsDir(userDataDir: string): string {
  return join(userDataDir, 'workstream-pipelines', 'peer-gate-runs')
}

export function peerIntentPathFor(userDataDir: string, workspaceKey: string): string {
  return join(peerGateRunsDir(userDataDir), `${sha256Hex(workspaceKey)}.json`)
}

function isErrorWithReason(error: unknown, reason: string): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  return 'reason' in error && error.reason === reason
}

function isErrorWithCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  return 'code' in error && error.code === code
}

export async function reconcilePeerGateRunsInDir(userDataDir: string): Promise<void> {
  const dir = peerGateRunsDir(userDataDir)
  let files: string[]
  try {
    files = await readdir(dir)
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') {
      return
    }
    throw error
  }

  for (const file of files) {
    if (!file.endsWith('.json') || file.startsWith('.')) {
      continue
    }
    const intentPath = join(dir, file)
    let parsedIntent: PeerGateIntentRecord | null = null
    try {
      const raw = await readFile(intentPath, 'utf8')
      const parsed = peerGateIntentSchema.safeParse(JSON.parse(raw))
      if (parsed.success) {
        parsedIntent = parsed.data
      }
    } catch {
      // Corrupt or unreadable intent file is removed so startup proceeds.
    }

    if (!parsedIntent) {
      await rm(intentPath, { force: true }).catch(() => undefined)
      continue
    }

    let overlayRestored = true
    if (parsedIntent.overlay) {
      try {
        overlayRestored = await restoreOverlayFile(
          parsedIntent.memberPath,
          parsedIntent.overlay.path
        )
        if (!overlayRestored) {
          console.warn(
            `[pipelines] Failed to restore peer gate overlay for ${parsedIntent.workspaceKey}: workspace unavailable or path invalid.`
          )
        }
      } catch (error) {
        overlayRestored = false
        console.warn(
          `[pipelines] Failed to restore peer gate overlay for ${parsedIntent.workspaceKey}:`,
          error
        )
      }
    }

    for (const tempWorktree of parsedIntent.tempWorktrees) {
      await removeTempWorktree(parsedIntent.memberPath, tempWorktree.path)
    }
    if (parsedIntent.tempWorktrees.length > 0) {
      await gitExecFileAsync(['worktree', 'prune'], { cwd: parsedIntent.memberPath }).catch(
        () => undefined
      )
    }

    if (overlayRestored) {
      await rm(intentPath, { force: true }).catch(() => undefined)
    }
  }
}

async function readLockedTestAcrossStages(args: {
  userDataDir: string
  lockedTests: PipelineLockedTests
  workstreamId: string
  pipelineRunId: string
  expectedSha256: string
  preferredStageId: string
}): Promise<{ ok: true; utf8: string } | { ok: false; reason: 'locked-test-corrupt' }> {
  const direct = await args.lockedTests.readVerified({
    workstreamId: args.workstreamId,
    pipelineRunId: args.pipelineRunId,
    stageId: args.preferredStageId,
    expectedSha256: args.expectedSha256
  })
  if (direct.ok) {
    return direct
  }
  const runDir = join(
    args.userDataDir,
    'workstream-pipelines',
    args.workstreamId,
    args.pipelineRunId
  )
  let names: string[]
  try {
    names = await readdir(runDir)
  } catch {
    return { ok: false, reason: 'locked-test-corrupt' }
  }
  for (const name of names) {
    if (!name.endsWith('.locked-test')) {
      continue
    }
    const stageId = name.slice(0, -'.locked-test'.length)
    const candidate = await args.lockedTests.readVerified({
      workstreamId: args.workstreamId,
      pipelineRunId: args.pipelineRunId,
      stageId,
      expectedSha256: args.expectedSha256
    })
    if (candidate.ok) {
      return candidate
    }
  }
  return { ok: false, reason: 'locked-test-corrupt' }
}

async function buildPeerGateSpec(args: {
  userDataDir: string
  lockedTests: PipelineLockedTests
  workstreamId: string
  pipelineRunId: string | null
  stageId: string
  includeStageId?: boolean
  stageRun: StageRunState
  gate: Extract<PipelineStage['gate'], { kind: 'evidence' }>
  member: Member
}): Promise<{ ok: true; spec: PeerGateCheckSpec } | { ok: false; result: MemberGateCheckResult }> {
  const { userDataDir, lockedTests, workstreamId, pipelineRunId, stageRun, gate, member } = args
  const stageIdField = args.includeStageId ? { stageId: args.stageId } : {}
  const checkWrittenPaths = stageRun.checkWrittenPaths[member.workspaceKey] ?? []

  if (gate.check === 'test-fails-now') {
    if (!stageRun.declaredTest) {
      return {
        ok: false,
        result: {
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'failed',
          summary: 'No reproduction test was declared via stage handoff.',
          outputTail: null
        }
      }
    }
    return {
      ok: true,
      spec: {
        ...stageIdField,
        check: 'test-fails-now',
        command: stageRun.declaredTest.command,
        testFilePath: stageRun.declaredTest.testFilePath,
        timeoutSeconds: gate.timeoutSeconds,
        ...(gate.failedTestPattern !== undefined
          ? { failedTestPattern: gate.failedTestPattern }
          : {}),
        checkWrittenPaths
      }
    }
  }

  if (gate.check === 'fails-at-base-passes-now') {
    if (parseWorkspaceKey(member.workspaceKey)?.type === 'folder') {
      return {
        ok: true,
        spec: {
          ...stageIdField,
          check: 'fails-at-base-passes-now',
          timeoutSeconds: gate.timeoutSeconds,
          checkWrittenPaths
        }
      }
    }
    const startingCommit = stageRun.startingCommitByMember[member.workspaceKey]
    if (stageRun.lockedTest) {
      if (!pipelineRunId) {
        return {
          ok: false,
          result: {
            memberKey: member.workspaceKey,
            hostId: member.hostId,
            status: 'check-error',
            reason: 'locked-test-corrupt',
            summary: 'Missing pipelineRunId for locked reproduction test lookup.',
            outputTail: null
          }
        }
      }
      const verified = await readLockedTestAcrossStages({
        userDataDir,
        lockedTests,
        workstreamId,
        pipelineRunId,
        expectedSha256: stageRun.lockedTest.contentsSha256,
        preferredStageId: stageRun.stageId
      })
      if (!verified.ok) {
        return {
          ok: false,
          result: {
            memberKey: member.workspaceKey,
            hostId: member.hostId,
            status: 'check-error',
            reason: 'locked-test-corrupt',
            summary: 'Locked reproduction test is missing or failed sha256 verification.',
            outputTail: null
          }
        }
      }
      return {
        ok: true,
        spec: {
          ...stageIdField,
          check: 'fails-at-base-passes-now',
          command: stageRun.lockedTest.command,
          testFilePath: stageRun.lockedTest.testFilePath,
          timeoutSeconds: gate.timeoutSeconds,
          ...(gate.failedTestPattern !== undefined
            ? { failedTestPattern: gate.failedTestPattern }
            : {}),
          ...(startingCommit !== undefined ? { startingCommit } : {}),
          locked: {
            contentsUtf8: verified.utf8,
            contentsSha256: stageRun.lockedTest.contentsSha256
          },
          checkWrittenPaths
        }
      }
    }
    if (stageRun.declaredTest) {
      return {
        ok: true,
        spec: {
          ...stageIdField,
          check: 'fails-at-base-passes-now',
          command: stageRun.declaredTest.command,
          testFilePath: stageRun.declaredTest.testFilePath,
          timeoutSeconds: gate.timeoutSeconds,
          ...(gate.failedTestPattern !== undefined
            ? { failedTestPattern: gate.failedTestPattern }
            : {}),
          ...(startingCommit !== undefined ? { startingCommit } : {}),
          checkWrittenPaths
        }
      }
    }
    return {
      ok: false,
      result: {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'failed',
        summary: 'No locked or declared reproduction test is available.',
        outputTail: null
      }
    }
  }

  return {
    ok: true,
    spec: {
      ...stageIdField,
      check: gate.check,
      ...(gate.command !== undefined ? { command: gate.command } : {}),
      timeoutSeconds: gate.timeoutSeconds,
      checkWrittenPaths
    }
  }
}

export async function runRemoteMemberGate(args: {
  userDataDir: string
  lockedTests: PipelineLockedTests
  peer?: PeerGateHostPort
  workstreamId: string
  pipelineRunId: string | null
  stageId: string
  stageRun: StageRunState
  gate: Extract<PipelineStage['gate'], { kind: 'evidence' }>
  member: Member
}): Promise<MemberGateCheckResult> {
  const {
    userDataDir,
    lockedTests,
    peer,
    workstreamId,
    pipelineRunId,
    stageId,
    stageRun,
    gate,
    member
  } = args
  const parsedHost = parseExecutionHostId(member.hostId)
  if (parsedHost?.kind !== 'runtime' || !peer) {
    return {
      memberKey: member.workspaceKey,
      hostId: member.hostId,
      status: 'not-applicable',
      reason: 'remote-host-unsupported',
      summary: 'Remote host does not support pipeline gate checks.',
      outputTail: null
    }
  }

  const environmentId = parsedHost.environmentId
  let supported: boolean
  let supportedV2 = false
  try {
    if (peer.hasCapability) {
      supported = await peer.hasCapability(environmentId, WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY)
      if (supported) {
        supportedV2 = await peer
          .hasCapability(environmentId, WORKSTREAM_PIPELINES_PEER_GATE_V2_CAPABILITY)
          .catch(() => false)
      }
    } else {
      const statusRaw = await peer.callPeer(
        environmentId,
        'status.get',
        undefined,
        PEER_CAPABILITY_TIMEOUT_MS
      )
      const caps =
        statusRaw && typeof statusRaw === 'object' && 'capabilities' in statusRaw
          ? statusRaw.capabilities
          : null
      supported = Array.isArray(caps) && caps.includes(WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY)
      supportedV2 =
        Array.isArray(caps) && caps.includes(WORKSTREAM_PIPELINES_PEER_GATE_V2_CAPABILITY)
    }
  } catch (error) {
    return {
      memberKey: member.workspaceKey,
      hostId: member.hostId,
      status: 'check-error',
      reason: 'peer-unreachable',
      summary: `Peer host unreachable: ${error instanceof Error ? error.message : String(error)}`,
      outputTail: null
    }
  }

  if (!supported) {
    return {
      memberKey: member.workspaceKey,
      hostId: member.hostId,
      status: 'not-applicable',
      reason: 'remote-host-unsupported',
      summary: 'Remote host lacks workstream-pipelines-peer-gate.v1 capability.',
      outputTail: null
    }
  }

  const specResult = await buildPeerGateSpec({
    userDataDir,
    lockedTests,
    workstreamId,
    pipelineRunId,
    stageId,
    includeStageId: supportedV2,
    stageRun,
    gate,
    member
  })
  if (!specResult.ok) {
    return specResult.result
  }

  const timeoutMs = 2 * gate.timeoutSeconds * 1000 + 60_000
  let peerResult: MemberGateCheckResult
  try {
    const raw = await peer.callPeer(
      environmentId,
      'pipeline.runGateCheck',
      { workspaceKey: member.workspaceKey, check: specResult.spec },
      timeoutMs
    )
    peerResult = memberGateCheckResultSchema.parse(raw)
  } catch (error) {
    if (
      isErrorWithCode(error, 'method_not_found') ||
      isErrorWithReason(error, 'method_not_found')
    ) {
      return {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'not-applicable',
        reason: 'remote-host-unsupported',
        summary: 'Remote host does not implement pipeline.runGateCheck.',
        outputTail: null
      }
    }
    return {
      memberKey: member.workspaceKey,
      hostId: member.hostId,
      status: 'check-error',
      reason: 'peer-unreachable',
      summary: `Peer gate check failed: ${error instanceof Error ? error.message : String(error)}`,
      outputTail: null
    }
  }

  const normalized: MemberGateCheckResult = {
    ...peerResult,
    memberKey: member.workspaceKey,
    hostId: member.hostId
  }

  if (
    normalized.status === 'passed' &&
    gate.check === 'test-fails-now' &&
    normalized.lockedContents
  ) {
    const byteLength = Buffer.byteLength(normalized.lockedContents.utf8, 'utf8')
    if (byteLength > MAX_LOCKED_TEST_BYTES) {
      return {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'check-error',
        reason: 'test-too-large',
        summary: `Locked test file exceeds ${MAX_LOCKED_TEST_BYTES} bytes.`,
        outputTail: normalized.outputTail
      }
    }
    if (sha256Hex(normalized.lockedContents.utf8) !== normalized.lockedContents.sha256) {
      return {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'check-error',
        reason: 'locked-test-corrupt',
        summary: 'Locked test payload sha256 mismatch from peer.',
        outputTail: normalized.outputTail
      }
    }
    if (!pipelineRunId) {
      return {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'check-error',
        summary: 'Missing pipelineRunId for locked reproduction test storage.',
        outputTail: normalized.outputTail
      }
    }
    await lockedTests.save({
      workstreamId,
      pipelineRunId,
      stageId,
      utf8: normalized.lockedContents.utf8
    })
  }

  const { lockedContents: _stripped, ...strippedResult } = normalized
  return strippedResult
}
