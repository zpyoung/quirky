import { readFile } from 'node:fs/promises'
import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import {
  resolveCastFromCandidates,
  type CastResolutionResult
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  CastOverride,
  MemberGateCheckResult,
  ModelFamily,
  PipelineRun,
  PipelineStage,
  StageCast,
  StageDecisionKind,
  StageRunState,
  StageSessionRole
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { emitSignal, readHeadsForMembers, type PipelineRuntimeContext } from './pipeline-context'
import { isLocalHostId, isRemoteTreeFingerprintDirty } from './pipeline-git-readers'
import { PipelineLockedTests, sha256Hex } from './pipeline-locked-tests'
import { buildStageDecisionQuestion, resolveOutputAbsolutePath } from './pipeline-stage-helpers'
import { isAuthor } from './workstream-authorship'
import { workstreamError } from './workstream-escalation-port'

export async function resolveStageCast(
  ctx: PipelineRuntimeContext,
  args: {
    workstream: Workstream
    cast: StageCast | null
    override: CastOverride | null
    role: StageSessionRole
    stageSkill: string | null
    allowPromptOnly: boolean
    isRemoteMember: boolean
    memberPath: string | null
    authorFamilies: readonly ModelFamily[]
  }
): Promise<CastResolutionResult> {
  const { workstream } = args
  const enabledAgents = await ctx.deps.enabledAgents()
  const skillAvailability = args.stageSkill
    ? await ctx.deps.skillAvailability({
        skill: args.stageSkill,
        homePath: workstream.home.folderPath,
        memberPath: args.memberPath
      })
    : null

  return resolveCastFromCandidates({
    cast: args.cast,
    defaultWorkerAgent:
      workstream.settings.defaultWorkerAgent !== null &&
      isTuiAgent(workstream.settings.defaultWorkerAgent)
        ? workstream.settings.defaultWorkerAgent
        : null,
    override: args.override,
    role: args.role,
    stageSkill: args.stageSkill,
    allowPromptOnly: args.allowPromptOnly,
    isRemoteMember: args.isRemoteMember,
    authorFamilies: args.authorFamilies,
    enabledAgents,
    tierOverrides: ctx.deps.tierOverrides?.(),
    skillAvailability
  })
}

export async function fileCastOrSkillFailureDecision(
  ctx: PipelineRuntimeContext,
  args: {
    workstreamId: string
    runId: string
    stage: PipelineStage
    state: StageRunState
    role: StageSessionRole
    round: number | null
    stageSkill: string | null
    memberKeys: string[]
    castFailure: Extract<CastResolutionResult, { ok: false }>
    signalSummary: string
  }
): Promise<Decision> {
  const kind: StageDecisionKind =
    args.castFailure.kind === 'missing-skill' ? 'missing-skill' : 'cast-fallback'
  const skill = args.castFailure.kind === 'missing-skill' ? args.castFailure.skill : args.stageSkill
  const { decision } = await ctx.deps.decisions.fileForPipeline(args.workstreamId, {
    question: buildStageDecisionQuestion({
      kind,
      stage: args.stage,
      state: args.state,
      skill: args.castFailure.kind === 'missing-skill' ? args.castFailure.skill : null,
      role: args.role
    }),
    options: optionsForStageDecision(kind, {
      flatOptions: args.castFailure.kind === 'no-agent-fits' ? args.castFailure.options : undefined
    }),
    stage: {
      kind,
      pipelineRunId: args.runId,
      stageId: args.stage.id,
      round: args.round,
      sessionId: null,
      skill,
      degradedFrom: [],
      memberKeys: args.memberKeys
    }
  })
  emitSignal(
    ctx,
    args.workstreamId,
    'stage-session-launch-failed',
    `${args.stage.id}:${args.round ?? 0}:${args.role}`,
    args.signalSummary,
    false
  )
  return decision
}
export function resolveLaunchMember(
  workstream: Workstream,
  memberWorkspaceKey: string | undefined,
  memberHostId: string | undefined
): Member | null {
  if (memberWorkspaceKey === undefined) {
    return workstream.members.length === 1 ? workstream.members[0]! : null
  }
  const found = workstream.members.find(
    (member) =>
      member.workspaceKey === memberWorkspaceKey &&
      (memberHostId === undefined || member.hostId === memberHostId)
  )
  if (!found) {
    throw workstreamError(
      'worker_not_member',
      `Workspace "${memberWorkspaceKey}" is not a member of this workstream.`
    )
  }
  return found
}

export async function selectEvidenceGateMembers(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  run: PipelineRun,
  stage: PipelineStage,
  state: StageRunState
): Promise<Member[]> {
  if (workstream.members.length === 0) {
    return [
      {
        hostId: workstream.ownerHostId,
        workspaceKey: workstream.home.workspaceKey,
        ownership: 'owned',
        repoIdentity: null,
        branch: null,
        addedAt: workstream.createdAt,
        addedBy: 'user'
      }
    ]
  }

  if (stage.gate.kind === 'evidence') {
    const targetKey =
      stage.gate.check === 'test-fails-now'
        ? state.declaredTest?.memberKey
        : stage.gate.check === 'fails-at-base-passes-now'
          ? (state.lockedTest?.memberKey ?? state.declaredTest?.memberKey)
          : undefined
    if (targetKey) {
      const matched = workstream.members.filter((m) => m.workspaceKey === targetKey)
      if (matched.length > 0) {
        return matched
      }
    }
  }

  let inspectedAnyMember = false
  const changedMembers: Member[] = []
  for (const member of workstream.members) {
    const startingCommit = state.startingCommitByMember[member.workspaceKey]
    if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
      const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
      if (!resolved) {
        changedMembers.push(member)
        continue
      }
      if (resolved.kind === 'folder') {
        inspectedAnyMember = true
        const hasAuthorship = (workstream.authorship?.[member.workspaceKey]?.length ?? 0) > 0
        const hasSession = Object.values(run.stages).some((s) =>
          s.sessions.some((b) => b.memberKey === member.workspaceKey)
        )
        if (hasAuthorship || hasSession) {
          changedMembers.push(member)
        }
        continue
      }
      const head = await ctx.readGitHead(resolved.path)
      const changedFiles = await ctx.readGitChangedFiles(resolved.path, workstream.branchBase)
      const diffNumstat = await ctx.readGitDiffNumstat(resolved.path, workstream.branchBase)
      const dirty = await ctx.readGitDirty(resolved.path)
      const gitStateUnreadable =
        head === null || dirty === null || changedFiles === null || diffNumstat === null
      if (gitStateUnreadable) {
        changedMembers.push(member)
        continue
      }
      inspectedAnyMember = true
      const changedByHead = Boolean(startingCommit && head !== startingCommit)
      const changedByDiff =
        (changedFiles !== null && changedFiles.length > 0) ||
        (diffNumstat !== null && diffNumstat > 0) ||
        dirty === true
      if (changedByHead || changedByDiff) {
        changedMembers.push(member)
      }
    } else if (ctx.deps.readPeerMemberState) {
      const peer = await ctx.deps
        .readPeerMemberState(member.hostId, member.workspaceKey, workstream.branchBase)
        .catch(() => null)
      if (!peer || !peer.head || peer.diffLines === null) {
        changedMembers.push(member)
        continue
      }
      inspectedAnyMember = true
      const changedByHead = Boolean(startingCommit && peer.head !== startingCommit)
      const changedByDiff = peer.diffLines > 0
      if (changedByHead || changedByDiff) {
        changedMembers.push(member)
      }
    } else {
      changedMembers.push(member)
    }
  }

  if (changedMembers.length > 0) {
    return changedMembers
  }
  return inspectedAnyMember ? [] : workstream.members
}

export async function evaluateReviewerGate(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  stage: PipelineStage,
  state: StageRunState
): Promise<{
  passed: boolean
  reason: string
  failedResults: MemberGateCheckResult[]
  relayedSummaries: string[]
  relayedMemberKeys: string[]
}> {
  const memberKeys =
    workstream.members.length > 0 ? workstream.members.map((m) => m.workspaceKey) : ['_home_']
  const heads = await readHeadsForMembers(ctx, workstream, workstream.members)
  const relayedSummaries: string[] = []
  const relayedMemberKeys: string[] = []
  const failedResults: MemberGateCheckResult[] = []
  const failureReasons: string[] = []

  const pushFailure = (
    memberKey: string,
    status: MemberGateCheckResult['status'],
    summary: string
  ): void => {
    const hostId =
      workstream.members.find((m) => m.workspaceKey === memberKey)?.hostId ?? workstream.ownerHostId
    failedResults.push({
      memberKey,
      hostId,
      status,
      summary,
      outputTail: null
    })
    failureReasons.push(summary)
  }

  for (const memberKey of memberKeys) {
    const matchingVerdicts = state.verdicts.filter(
      (v) => v.memberKey === memberKey && (stage.rounds === null || v.round === state.round)
    )
    const latest = matchingVerdicts.at(-1)
    if (!latest) {
      pushFailure(memberKey, 'failed', `No reviewer verdict recorded for ${memberKey}`)
      continue
    }
    if (latest.status !== 'pass') {
      pushFailure(memberKey, 'failed', `Latest verdict for ${memberKey} is ${latest.status}`)
      continue
    }

    const verdictBinding = state.sessions.findLast(
      (s) =>
        s.sessionId === latest.bySessionId &&
        s.role === 'check' &&
        (stage.rounds === null || s.round === latest.round)
    )
    const sessionTainted = state.sessions.some(
      (s) => s.sessionId === latest.bySessionId && s.taintedAsAuthor
    )
    if (
      latest.relayedBy === null &&
      (isAuthor(workstream, latest.bySessionId) ||
        verdictBinding?.taintedAsAuthor ||
        sessionTainted)
    ) {
      pushFailure(
        memberKey,
        'failed',
        `Verdict for ${memberKey} was recorded by an author session (${latest.bySessionId})`
      )
      continue
    }

    if (memberKey !== '_home_') {
      const busy =
        ctx.deps.gateRunner.lease.isHeld(memberKey) ||
        (await ctx.deps.isMemberBusy?.(memberKey)) === true
      if (busy) {
        pushFailure(
          memberKey,
          'member-busy',
          `Member ${memberKey} has an active gate or agent session.`
        )
        continue
      }

      const member = workstream.members.find((m) => m.workspaceKey === memberKey)
      if (!member || isLocalHostId(member.hostId, workstream.ownerHostId)) {
        const resolved = await ctx.deps.resolveLocalWorkspace(memberKey)
        if (resolved?.kind === 'git' && (await ctx.readGitDirty(resolved.path)) === true) {
          pushFailure(
            memberKey,
            'commit-first',
            `Commit or clean uncommitted changes in ${memberKey} before advancing.`
          )
          continue
        }
      } else if (ctx.deps.readPeerMemberState) {
        const peer = await ctx.deps
          .readPeerMemberState(member.hostId, member.workspaceKey)
          .catch(() => null)
        if (peer && isRemoteTreeFingerprintDirty(peer.treeFingerprint)) {
          pushFailure(
            memberKey,
            'commit-first',
            `Commit or clean uncommitted changes in ${memberKey} before advancing.`
          )
          continue
        }
      }
    }

    const currentHead = heads[memberKey]
    const verdictHead = latest.headByMember[memberKey]
    if (currentHead && verdictHead && currentHead !== verdictHead) {
      pushFailure(
        memberKey,
        'failed',
        `Verdict for ${memberKey} was recorded at ${verdictHead.slice(0, 8)}, but HEAD is now ${currentHead.slice(0, 8)}`
      )
      continue
    }
    if (latest.relayedBy === 'orchestrator') {
      relayedSummaries.push(`${memberKey}: ${latest.summary}`)
      relayedMemberKeys.push(memberKey)
    }
  }

  if (failedResults.length > 0) {
    return {
      passed: false,
      reason: failureReasons.join('; '),
      failedResults,
      relayedSummaries: [],
      relayedMemberKeys: []
    }
  }

  return {
    passed: true,
    reason: 'ok',
    failedResults: [],
    relayedSummaries,
    relayedMemberKeys
  }
}

export async function findMissingOutputs(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  stage: PipelineStage,
  state: StageRunState
): Promise<{ key: string; path: string }[]> {
  let singleMemberPath: string | null = null
  if (workstream.members.length === 1) {
    const m = workstream.members[0]!
    if (isLocalHostId(m.hostId, workstream.ownerHostId)) {
      singleMemberPath = (await ctx.deps.resolveLocalWorkspace(m.workspaceKey))?.path ?? null
    }
  }
  const missing: { key: string; path: string }[] = []
  for (const spec of stage.outputs) {
    const declaredPath = state.outputs[spec.key] ?? spec.path
    const absPath = resolveOutputAbsolutePath(workstream, declaredPath, singleMemberPath)
    if (!(await ctx.fileExists(absPath))) {
      missing.push({ key: spec.key, path: declaredPath })
    }
  }
  return missing
}

export async function buildLockedTestMetadata(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  pipelineRunId: string,
  stageId: string,
  declaredTest: { memberKey: string; command: string; testFilePath: string }
) {
  const member = workstream.members.find((m) => m.workspaceKey === declaredTest.memberKey)
  const hostId = member?.hostId ?? workstream.ownerHostId
  let commitOid = 'unborn'
  if (isLocalHostId(hostId, workstream.ownerHostId)) {
    const resolved = await ctx.deps.resolveLocalWorkspace(declaredTest.memberKey)
    if (resolved?.kind === 'git') {
      commitOid = (await ctx.readGitHead(resolved.path)) ?? 'unborn'
    } else if (resolved?.kind === 'folder') {
      commitOid = 'folder'
    }
  } else if (ctx.deps.readPeerMemberState) {
    const peerState = await ctx.deps
      .readPeerMemberState(hostId, declaredTest.memberKey)
      .catch(() => null)
    commitOid = peerState?.head || 'unknown'
  }

  let contentsSha256: string | null = null
  if (ctx.deps.readLockedTestSha) {
    contentsSha256 = await ctx.deps.readLockedTestSha({
      workstreamId: workstream.id,
      pipelineRunId,
      stageId
    })
  } else if (ctx.deps.userDataDir) {
    const lockedPath = new PipelineLockedTests(ctx.deps.userDataDir).pathFor(
      workstream.id,
      pipelineRunId,
      stageId
    )
    const utf8 = await readFile(lockedPath, 'utf8').catch(() => null)
    if (utf8 !== null) {
      contentsSha256 = sha256Hex(utf8)
    }
  }

  return {
    memberKey: declaredTest.memberKey,
    hostId,
    command: declaredTest.command,
    testFilePath: declaredTest.testFilePath,
    commitOid,
    contentsSha256:
      contentsSha256 ?? sha256Hex(`${declaredTest.command}\0${declaredTest.testFilePath}`)
  }
}
