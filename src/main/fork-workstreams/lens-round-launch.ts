import type {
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
import { lensRoundError } from './lens-round-locate'
import type { PipelineRuntimeContext } from './pipeline-context'
import { fileCastOrSkillFailureDecision, resolveStageCast } from './pipeline-member-selection'
import { isLocalHostId } from './pipeline-stage-helpers'
import { authorFamilies } from './workstream-authorship'
import { dismissedFor, needsFixPacket } from './rulings-ledger'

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
}

export type PreparedLens = {
  cast: Extract<CastResolutionResult, { ok: true }>
  brief: string
}

const DEFAULT_LENS_CAST: StageCast = {
  primary: { kind: 'rule', rule: 'different-family' },
  fallbacks: []
}

const sourcesByContext = new WeakMap<PipelineRuntimeContext, Map<string, LensRoundSource>>()

function sourceKey(runId: string, stageId: string, checkpointId: string | null, round: number) {
  return `${runId}:${stageId}:${checkpointId ?? ''}:${round}`
}

/** Remembers a round's launch inputs in memory so a relaunch can rebuild the brief. */
export function rememberSource(
  ctx: PipelineRuntimeContext,
  ref: { runId: string; stageId: string; checkpointId: string | null },
  source: LensRoundSource
): void {
  const sources = sourcesByContext.get(ctx) ?? new Map<string, LensRoundSource>()
  sources.set(sourceKey(ref.runId, ref.stageId, ref.checkpointId, source.round), source)
  sourcesByContext.set(ctx, sources)
}

export function recallSource(
  ctx: PipelineRuntimeContext,
  ref: { runId: string; stageId: string; checkpointId: string | null; round: number }
): LensRoundSource | null {
  return (
    sourcesByContext
      .get(ctx)
      ?.get(sourceKey(ref.runId, ref.stageId, ref.checkpointId, ref.round)) ?? null
  )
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
  const cast = await resolveStageCast(ctx, {
    workstream,
    cast: lens.cast ?? DEFAULT_LENS_CAST,
    override: null,
    role: 'check',
    stageSkill: lens.skill,
    allowPromptOnly: state.allowPromptOnly,
    isRemoteMember: isRemote,
    memberPath: isRemote ? null : source.memberPath,
    authorFamilies: authorFamilies(workstream, [memberKey])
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
      memberKeys: [memberKey],
      castFailure: cast,
      signalSummary: `Could not launch lens ${lens.id} for ${stage.name}`
    })
    throw lensRoundError('lens_launch_failed', `No agent can run lens ${lens.id} (${cast.kind}).`)
  }
  const ledger = workstream.rulingsLedger ?? []
  const closureOpen =
    source.mode === 'closure'
      ? ledger.filter(
          (entry) =>
            entry.stageId === stage.id &&
            entry.finding.lensId === lens.id &&
            needsFixPacket(entry) &&
            entry.lastSeenRound === source.round - 1
        )
      : []
  const brief = buildLensBrief({
    lens,
    skillPointer: state.allowPromptOnly ? null : lens.skill,
    depth: source.depth,
    round: source.round,
    mode: source.mode,
    rangeBase: source.rangeBase,
    rangeHead: source.rangeHead,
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
    additionalDirectories: []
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
