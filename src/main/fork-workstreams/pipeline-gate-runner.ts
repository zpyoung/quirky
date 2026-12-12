import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type {
  GateRunIntent,
  MemberGateCheckResult,
  PeerMemberState,
  PeerReadMemberStateParams,
  PeerRunGateCheckParams,
  PipelineGateOverridesByStage,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import {
  projectStructuredAgentSessionStatus,
  type StructuredAgentSessionProjectedStatus
} from '../../shared/structured-agent-session-projection'
import { isSameWorkspaceId, parseWorkspaceKey } from '../../shared/workspace-scope'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import {
  readFolderTreeFingerprint,
  readGitMemberState,
  type ResolvedLocalWorkspace
} from './pipeline-gate-git'
import { MemberGateLease, isMemberBusy, runLocalCycle } from './pipeline-gate-local-cycle'
import {
  reconcilePeerGateRunsInDir,
  runRemoteMemberGate,
  type PeerGateHostPort
} from './pipeline-gate-peer'
import { resolvePeerEffectiveGate, resolveStageEffectiveGate } from './pipeline-gate-repo-overrides'
import { LockedTestTooLargeError, PipelineLockedTests } from './pipeline-locked-tests'
import type { RollupAgentRow } from './workstream-rollup-port'

export { MemberGateLease }
export type { PeerGateHostPort, ResolvedLocalWorkspace }

export type PipelineGateRunnerDeps = {
  userDataDir: string
  lockedTests?: PipelineLockedTests
  lease?: MemberGateLease
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  readAgentRows: () => readonly RollupAgentRow[] | Promise<readonly RollupAgentRow[]>
  listStructuredSessionStatuses?: (
    workspaceKey: string
  ) =>
    | readonly StructuredAgentSessionProjectedStatus[]
    | Promise<readonly StructuredAgentSessionProjectedStatus[]>
  turnsStartedIn?: (workspaceKey: string) => number
  getHostedReviewForBranch: (args: {
    repoSelector: string
    branch: string
    force?: boolean
  }) => Promise<HostedReviewInfo | null>
  peer?: PeerGateHostPort
  gateOverridesForRepo?: (
    repoId: string
  ) => Promise<PipelineGateOverridesByStage> | PipelineGateOverridesByStage
  now?: () => Date
  tempRootDir?: string
}

export type RunGateArgs = {
  workstream: Workstream
  stage: PipelineStage
  stageRun: StageRunState
  members: readonly Member[]
  pipelineRunId?: string
  persistGateIntent?: (intent: GateRunIntent | null) => Promise<void>
}

export function createLocalWorkspaceResolver(runtime: {
  showManagedWorktree: (
    selector: string
  ) => Promise<{ path: string; repoId: string; branch: string | null }>
  listFolderWorkspaces: () => readonly { id: string; folderPath: string }[]
}): PipelineGateRunnerDeps['resolveLocalWorkspace'] {
  return async (workspaceKey) => {
    const scope = parseWorkspaceKey(workspaceKey)
    if (!scope) {
      return null
    }
    if (scope.type === 'folder') {
      const folder = runtime
        .listFolderWorkspaces()
        .find((entry) => entry.id === scope.folderWorkspaceId)
      return folder ? { kind: 'folder', path: folder.folderPath } : null
    }
    try {
      const worktree = await runtime.showManagedWorktree(`id:${scope.worktreeId}`)
      return {
        kind: 'git',
        path: worktree.path,
        repoId: worktree.repoId,
        branch: worktree.branch || null
      }
    } catch {
      return null
    }
  }
}

export function createStructuredSessionStatusReader(
  getHost: () => StructuredAgentSessionHost | null = getStructuredAgentSessionHost
): NonNullable<PipelineGateRunnerDeps['listStructuredSessionStatuses']> {
  return async (workspaceKey) => {
    const host = getHost()
    const scope = parseWorkspaceKey(workspaceKey)
    if (!host || !scope) {
      return []
    }
    const records = host.deps.store.listRecords().filter((record) => {
      if (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
        return false
      }
      if (scope.type === 'folder') {
        return (
          record.location.workspaceKind === 'folder' &&
          isSameWorkspaceId(record.location.workspaceId, scope.folderWorkspaceId)
        )
      }
      return (
        record.location.workspaceKind !== 'folder' &&
        record.location.workspaceId === scope.worktreeId
      )
    })

    const statuses: StructuredAgentSessionProjectedStatus[] = []
    for (const record of records) {
      try {
        const snapshot = await host.journalSnapshot(record.sessionId)
        statuses.push(
          projectStructuredAgentSessionStatus(
            snapshot.items,
            snapshot.submissions,
            record.lease.runtimeFence
          )
        )
      } catch {
        // Ignore sessions whose journal could not be opened.
      }
    }
    return statuses
  }
}

export class PipelineGateRunner {
  readonly lease: MemberGateLease
  private readonly lockedTests: PipelineLockedTests
  private readonly now: () => Date

  constructor(private readonly deps: PipelineGateRunnerDeps) {
    this.lease = deps.lease ?? new MemberGateLease()
    this.lockedTests = deps.lockedTests ?? new PipelineLockedTests(deps.userDataDir)
    this.now = deps.now ?? (() => new Date())
  }

  async runGate(args: RunGateArgs): Promise<MemberGateCheckResult[]> {
    const { workstream, stage, stageRun, members } = args
    if (stage.gate.kind !== 'evidence') {
      return []
    }
    const gate = stage.gate
    const pipelineRunId = args.pipelineRunId ?? workstream.pipelineRun?.id ?? null
    const results: MemberGateCheckResult[] = []

    for (const member of members) {
      if (member.hostId !== LOCAL_EXECUTION_HOST_ID) {
        results.push(
          await runRemoteMemberGate({
            userDataDir: this.deps.userDataDir,
            lockedTests: this.lockedTests,
            peer: this.deps.peer,
            workstreamId: workstream.id,
            pipelineRunId,
            stageId: stage.id,
            stageRun,
            gate,
            member
          })
        )
        continue
      }

      const workspace = await this.deps.resolveLocalWorkspace(member.workspaceKey)
      if (!workspace) {
        results.push({
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'check-error',
          summary: `Workspace ${member.workspaceKey} was not found on this host.`,
          outputTail: null
        })
        continue
      }

      const resolvedSpec = await this.resolveLocalCheckSpec({
        workstream,
        pipelineRunId,
        stageRun,
        gate,
        member,
        workspace,
        stageId: stage.id
      })
      if (!resolvedSpec.ok) {
        results.push(resolvedSpec.result)
        continue
      }

      const cycleResult = await runLocalCycle(this.cycleDeps(), {
        workstreamId: workstream.id,
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        workspace,
        check: resolvedSpec.effectiveCheck,
        command: resolvedSpec.command,
        testFilePath: resolvedSpec.testFilePath,
        timeoutSeconds: resolvedSpec.effectiveTimeoutSeconds,
        failedTestPattern: gate.failedTestPattern,
        startingCommit: stageRun.startingCommitByMember[member.workspaceKey],
        locked: resolvedSpec.locked,
        checkWrittenPaths: stageRun.checkWrittenPaths[member.workspaceKey] ?? [],
        priorStatus: stageRun.status,
        persistGateIntent: args.persistGateIntent
      })

      if (
        cycleResult.status === 'passed' &&
        gate.check === 'test-fails-now' &&
        cycleResult.lockedContents
      ) {
        if (!pipelineRunId) {
          results.push({
            memberKey: member.workspaceKey,
            hostId: member.hostId,
            status: 'check-error',
            summary: 'Missing pipelineRunId for locked reproduction test storage.',
            outputTail: cycleResult.outputTail
          })
          continue
        }
        try {
          await this.lockedTests.save({
            workstreamId: workstream.id,
            pipelineRunId,
            stageId: stage.id,
            utf8: cycleResult.lockedContents.utf8
          })
        } catch (error) {
          if (error instanceof LockedTestTooLargeError) {
            results.push({
              memberKey: member.workspaceKey,
              hostId: member.hostId,
              status: 'check-error',
              reason: 'test-too-large',
              summary: error.message,
              outputTail: cycleResult.outputTail
            })
            continue
          }
          throw error
        }
      }

      const { lockedContents: _stripped, ...persistedResult } = cycleResult
      results.push(persistedResult)
    }

    return results
  }

  async executeLocalCheck(params: PeerRunGateCheckParams): Promise<MemberGateCheckResult> {
    const workspace = await this.deps.resolveLocalWorkspace(params.workspaceKey)
    if (!workspace) {
      throw new PublicRpcError(
        'not_found',
        'workspace_not_found',
        [],
        undefined,
        `Unknown workspace: ${params.workspaceKey}`
      )
    }
    const spec = params.check
    const peerGate = await resolvePeerEffectiveGate(this.deps.gateOverridesForRepo, {
      spec,
      repoId: workspace.kind === 'git' ? workspace.repoId : null,
      memberKey: params.workspaceKey
    })
    if ('result' in peerGate) {
      return peerGate.result
    }
    const effective = peerGate.effective
    return runLocalCycle(this.cycleDeps(), {
      workstreamId: null,
      memberKey: params.workspaceKey,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspace,
      check: effective.check,
      command: effective.command,
      testFilePath: spec.testFilePath,
      timeoutSeconds: effective.timeoutSeconds,
      failedTestPattern: spec.failedTestPattern,
      startingCommit: spec.startingCommit,
      locked: spec.locked,
      checkWrittenPaths: spec.checkWrittenPaths
    })
  }

  async readLocalMemberState(params: PeerReadMemberStateParams): Promise<PeerMemberState> {
    const workspace = await this.deps.resolveLocalWorkspace(params.workspaceKey)
    if (!workspace) {
      throw new PublicRpcError(
        'not_found',
        'workspace_not_found',
        [],
        undefined,
        `Unknown workspace: ${params.workspaceKey}`
      )
    }
    if (workspace.kind === 'folder') {
      return {
        head: '',
        treeFingerprint: await readFolderTreeFingerprint(workspace.path),
        diffLines: null
      }
    }
    return readGitMemberState(workspace.path, params.base)
  }

  async reconcilePeerGateRuns(): Promise<void> {
    return reconcilePeerGateRunsInDir(this.deps.userDataDir)
  }

  async isMemberBusy(workspaceKey: string): Promise<boolean> {
    return isMemberBusy(this.deps, workspaceKey)
  }

  private cycleDeps() {
    return {
      userDataDir: this.deps.userDataDir,
      lease: this.lease,
      now: this.now,
      tempRootDir: this.deps.tempRootDir,
      readAgentRows: this.deps.readAgentRows,
      listStructuredSessionStatuses: this.deps.listStructuredSessionStatuses,
      turnsStartedIn: this.deps.turnsStartedIn,
      getHostedReviewForBranch: this.deps.getHostedReviewForBranch
    }
  }

  private async resolveLocalCheckSpec(args: {
    workstream: Workstream
    pipelineRunId: string | null
    stageRun: StageRunState
    gate: Extract<PipelineStage['gate'], { kind: 'evidence' }>
    member: Member
    workspace: ResolvedLocalWorkspace
    stageId: string
  }): Promise<
    | {
        ok: true
        command?: string
        testFilePath?: string
        locked?: { contentsUtf8: string; contentsSha256: string }
        effectiveCheck: Extract<PipelineStage['gate'], { kind: 'evidence' }>['check']
        effectiveTimeoutSeconds: number
      }
    | { ok: false; result: MemberGateCheckResult }
  > {
    const { workstream, pipelineRunId, stageRun, gate, member, workspace, stageId } = args
    const workspaceKind = workspace.kind
    const effectiveGate = {
      effectiveCheck: gate.check,
      effectiveTimeoutSeconds: gate.timeoutSeconds
    }
    if (
      workspaceKind === 'folder' &&
      (gate.check === 'draft-pr-open' || gate.check === 'fails-at-base-passes-now')
    ) {
      return { ok: true, ...effectiveGate }
    }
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
        command: stageRun.declaredTest.command,
        testFilePath: stageRun.declaredTest.testFilePath,
        ...effectiveGate
      }
    }

    if (gate.check === 'fails-at-base-passes-now') {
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
        const sourceStageId = this.findLockedTestStageId(workstream, stageRun)
        const verified = await this.lockedTests.readVerified({
          workstreamId: workstream.id,
          pipelineRunId,
          stageId: sourceStageId,
          expectedSha256: stageRun.lockedTest.contentsSha256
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
          command: stageRun.lockedTest.command,
          testFilePath: stageRun.lockedTest.testFilePath,
          locked: {
            contentsUtf8: verified.utf8,
            contentsSha256: stageRun.lockedTest.contentsSha256
          },
          ...effectiveGate
        }
      }
      if (stageRun.declaredTest) {
        return {
          ok: true,
          command: stageRun.declaredTest.command,
          testFilePath: stageRun.declaredTest.testFilePath,
          ...effectiveGate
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

    const effective = await resolveStageEffectiveGate(this.deps.gateOverridesForRepo, {
      gate,
      memberKey: member.workspaceKey,
      hostId: member.hostId,
      repoId: workspace.kind === 'git' ? workspace.repoId : null,
      stageId
    })
    if (!effective.ok) {
      return effective
    }
    return {
      ok: true,
      command: effective.gate.command,
      effectiveCheck: effective.gate.check,
      effectiveTimeoutSeconds: effective.gate.timeoutSeconds
    }
  }

  private findLockedTestStageId(workstream: Workstream, stageRun: StageRunState): string {
    const targetSha = stageRun.lockedTest?.contentsSha256
    const stages = Object.values(workstream.pipelineRun?.stages ?? {})
    const match = stages.find(
      (candidate) =>
        candidate.stageId !== stageRun.stageId && candidate.lockedTest?.contentsSha256 === targetSha
    )
    return match?.stageId ?? stageRun.stageId
  }
}
