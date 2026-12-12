import type {
  LensRoundExtraMember,
  LensRoundMode,
  LensSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { CastResolutionResult } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  PipelineRun,
  PipelineStage,
  StageCast,
  StageRunState,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { buildLensBrief } from './lens-round-brief'
import { lensRoundError, listRounds } from './lens-round-locate'
import type { PipelineRuntimeContext } from './pipeline-context'
import { fileCastOrSkillFailureDecision, resolveStageCast } from './pipeline-member-selection'
import { isLocalHostId } from './pipeline-stage-helpers'
import { authorFamilies } from './workstream-authorship'
import { dismissedFor, fixedFindingRounds, openAccepted } from './rulings-ledger'

/** Everything a lens brief and cast need that the persisted round record does not hold. */
export type LensRoundSource = {
  lenses: LensSpec[]
  round: number
  mode: LensRoundMode
  rangeBase: string
  rangeHead: string
  depth: 'standard' | 'deep'
  criteria: string
  member: Member
  memberPath: string
  extraMembers?: LensRoundExtraMember[]
}

export type PreparedLens = {
  cast: Extract<CastResolutionResult, { ok: true }>
  brief: string
}

const DEFAULT_LENS_CAST: StageCast = {
  primary: { kind: 'rule', rule: 'different-family' },
  fallbacks: []
}

/**
 * Resolves a lens's cast against the authors of the range and builds its brief. A cast or skill
 * failure files the existing launch-failure decision and refuses, so nothing launches half-way.
 */
export async function prepareLensLaunch(
  ctx: PipelineRuntimeContext,
  args: {
    workstream: Workstream
    run: PipelineRun
    stage: PipelineStage
    state: StageRunState
    source: LensRoundSource
    lens: LensSpec
  }
): Promise<PreparedLens> {
  const { workstream, run, stage, state, source, lens } = args
  const isRemote = !isLocalHostId(source.member.hostId, workstream.ownerHostId)
  const memberKey = source.member.workspaceKey
  const extraKeys = (source.extraMembers ?? []).map((extra) => extra.memberKey)
  const cast = await resolveStageCast(ctx, {
    workstream,
    cast: lens.cast ?? DEFAULT_LENS_CAST,
    override: null,
    role: 'check',
    stageSkill: lens.skill,
    allowPromptOnly: state.allowPromptOnly,
    isRemoteMember: isRemote,
    memberPath: isRemote ? null : source.memberPath,
    authorFamilies: authorFamilies(workstream, [memberKey, ...extraKeys])
  })
  if (!cast.ok) {
    await fileCastOrSkillFailureDecision(ctx, {
      workstreamId: workstream.id,
      runId: run.id,
      stage,
      state,
      role: 'check',
      round: source.round,
      stageSkill: lens.skill,
      memberKeys: [memberKey, ...extraKeys],
      castFailure: cast,
      signalSummary: `Could not launch lens ${lens.id} for ${stage.name}`
    })
    throw lensRoundError('lens_launch_failed', `No agent can run lens ${lens.id} (${cast.kind}).`)
  }
  const closureOpen =
    source.mode === 'closure'
      ? openAccepted(
          workstream.rulingsLedger ?? [],
          stage.id,
          fixedFindingRounds(listRounds(state).map((owner) => owner.round))
        ).filter((entry) => entry.finding.id.startsWith(lens.idPrefix))
      : []
  const brief = buildLensBrief({
    lens,
    skillPointer: state.allowPromptOnly ? null : lens.skill,
    depth: source.depth,
    round: source.round,
    mode: source.mode,
    rangeBase: source.rangeBase,
    rangeHead: source.rangeHead,
    memberKey,
    memberPath: source.memberPath,
    ...(source.extraMembers ? { extraMembers: source.extraMembers } : {}),
    criteria: source.criteria,
    dismissed: dismissedFor(workstream),
    closureOpen
  })
  return { cast, brief }
}

export async function launchLensSession(
  ctx: PipelineRuntimeContext,
  args: { workstream: Workstream; stage: PipelineStage; source: LensRoundSource } & PreparedLens
): Promise<string> {
  const { workstream, stage, source, cast, brief } = args
  const isRemote = !isLocalHostId(source.member.hostId, workstream.ownerHostId)
  const { sessionId } = await ctx.deps.launchWorker({
    workstream,
    stage,
    role: 'check',
    member: source.member,
    memberPath: isRemote ? null : source.memberPath,
    surface: cast.surface,
    agent: cast.agent,
    model: cast.model,
    effort: cast.effort,
    brief,
    readOnly: true,
    interactive: false,
    additionalDirectories: (source.extraMembers ?? []).map((extra) => extra.memberPath)
  })
  return sessionId
}

/** The stage-session binding that lets the lens's session resolve its workstream and be author-checked. */
export function lensBinding(args: {
  sessionId: string
  source: LensRoundSource
  prepared: PreparedLens
  at: string
  relaunchOf: string | null
}): StageSessionBinding {
  const { sessionId, source, prepared, at, relaunchOf } = args
  return {
    sessionId,
    role: 'check',
    memberKey: source.member.workspaceKey,
    hostId: source.member.hostId,
    surface: prepared.cast.surface,
    agent: prepared.cast.agent,
    model: prepared.cast.model,
    family: prepared.cast.family,
    castReason: prepared.cast.reason,
    round: source.round,
    relaunchOf,
    taintedAsAuthor: false,
    startedAt: at,
    endedAt: null
  }
}
