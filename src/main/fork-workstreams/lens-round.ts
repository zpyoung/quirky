import type {
  LensReport,
  LensRoundExtraMember,
  LensRoundLensState,
  LensRoundMode,
  LensRoundRecord,
  LensSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { effectiveRelaunches } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  launchLensSession,
  lensBinding,
  prepareLensLaunch,
  type LensRoundSource,
  type PreparedLens
} from './lens-round-launch'
import {
  lensRoundError,
  requireDraftRound,
  requireDraftStage,
  requireRound,
  roundBySession,
  type RoundSelector
} from './lens-round-locate'
import {
  assertOrchestrator,
  emitSignal,
  fileRelaunchesExhausted,
  requireActiveStage,
  resolveWorkstreamIdForCaller,
  type PipelineRuntimeContext
} from './pipeline-context'
import { findUnsettledStageDecision, type PipelineCaller } from './pipeline-stage-helpers'
import { mergeFindings } from './rulings-ledger'
import { isAuthor } from './workstream-authorship'
import { workstreamError } from './workstream-escalation-port'

export { submitFixPackets, submitRulings, vetoRuling } from './lens-round-rulings'
export type { LensRoundSource } from './lens-round-launch'

const SUPPRESSED_BLOCK_MIN = 3
const SUPPRESSED_BLOCK_RATIO = 0.9

export type StartLensRoundInput = {
  wsId: string
  stageId: string
  lenses: LensSpec[]
  round: number
  mode: LensRoundMode
  rangeBase: string
  rangeHead: string
  depth: 'standard' | 'deep'
  criteria: string
  owner: 'review' | 'checkpoint'
  checkpointId?: string
  member: Member
  memberPath: string
  /** Further members the round reviews beside `member`, each with its own range. */
  extraMembers?: LensRoundExtraMember[]
  /** Runs inside the same mutate that binds the sessions, so the round is stored before any lens can report. */
  persist?: (state: StageRunState, record: LensRoundRecord) => void
}

function lensSpecFor(stage: PipelineStage, lensId: string): LensSpec | undefined {
  const lenses = [...(stage.review?.lenses ?? []), ...(stage.taskGraph?.checkpoints.lenses ?? [])]
  return lenses.find((lens) => lens.id === lensId)
}

/** Rebuilds launch inputs from the round record, or null for a round stored without them. */
function sourceFromRound(
  workstream: Workstream,
  stage: PipelineStage,
  round: LensRoundRecord
): LensRoundSource | null {
  const { launch } = round
  const member = launch
    ? workstream.members.find((candidate) => candidate.workspaceKey === launch.memberKey)
    : undefined
  if (!launch || !member) {
    return null
  }
  const lenses = Object.keys(round.lenses).flatMap((lensId) => {
    const spec = lensSpecFor(stage, lensId)
    return spec ? [spec] : []
  })
  return {
    lenses,
    round: round.round,
    mode: round.mode,
    rangeBase: round.rangeBase,
    rangeHead: round.rangeHead,
    depth: launch.depth,
    criteria: launch.criteria,
    member,
    memberPath: launch.memberPath,
    ...(launch.extraMembers?.length ? { extraMembers: launch.extraMembers } : {})
  }
}

function isBlockedReport(report: LensReport): boolean {
  const suppressed = report.suppressedCount
  const total = report.findings.length + suppressed
  return (
    report.status === 'not-reviewable' ||
    report.contestedCount > 0 ||
    (suppressed >= SUPPRESSED_BLOCK_MIN && suppressed >= SUPPRESSED_BLOCK_RATIO * total)
  )
}

/**
 * Launches one read-only check session per lens and returns the round record, lenses 'running'.
 * With `persist` the record is stored for the caller (Review stage or checkpoint) atomically with
 * the session bindings; without it the caller must store the record itself.
 */
export async function startLensRound(
  ctx: PipelineRuntimeContext,
  input: StartLensRoundInput
): Promise<LensRoundRecord> {
  const { workstream } = ctx.deps.workstreams.get(input.wsId)
  const { run, stage, state } = requireActiveStage(workstream, input.stageId)
  const ids = input.lenses.map((lens) => lens.id)
  if (ids.length === 0 || new Set(ids).size !== ids.length) {
    throw lensRoundError(
      'lens_round_invalid',
      'A lens round needs at least one lens, each with a distinct id.',
      'invalid_argument'
    )
  }
  const source: LensRoundSource = {
    lenses: input.lenses,
    round: input.round,
    mode: input.mode,
    rangeBase: input.rangeBase,
    rangeHead: input.rangeHead,
    depth: input.depth,
    criteria: input.criteria,
    member: input.member,
    memberPath: input.memberPath,
    ...(input.extraMembers?.length ? { extraMembers: input.extraMembers } : {})
  }
  const prepared: PreparedLens[] = []
  for (const lens of input.lenses) {
    prepared.push(await prepareLensLaunch(ctx, { workstream, run, stage, state, source, lens }))
  }

  const outcomes = await Promise.allSettled(
    prepared.map((entry) => launchLensSession(ctx, { workstream, stage, source, ...entry }))
  )
  const sessionIds = outcomes.flatMap((outcome) =>
    outcome.status === 'fulfilled' ? [outcome.value] : []
  )
  const stopLaunched = () =>
    Promise.all(
      sessionIds.map((sessionId) => ctx.deps.stopSession(sessionId).catch(() => undefined))
    )
  const failed = outcomes.find(
    (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
  )
  if (failed) {
    await stopLaunched()
    throw failed.reason
  }

  const at = new Date(ctx.now()).toISOString()
  const record: LensRoundRecord = {
    round: input.round,
    mode: input.mode,
    rangeBase: input.rangeBase,
    rangeHead: input.rangeHead,
    lenses: Object.fromEntries(
      ids.map((id, index): [string, LensRoundLensState] => [
        id,
        { sessionId: sessionIds[index]!, status: 'running', relaunches: 0, report: null }
      ])
    ),
    rulingsComplete: false,
    fixPackets: [],
    launch: {
      criteria: input.criteria,
      depth: input.depth,
      memberKey: input.member.workspaceKey,
      memberPath: input.memberPath,
      ...(source.extraMembers ? { extraMembers: structuredClone(source.extraMembers) } : {})
    }
  }
  try {
    await ctx.deps.workstreams.mutate(input.wsId, (draft) => {
      const draftState = requireDraftStage(draft, run.id, stage.id)
      sessionIds.forEach((sessionId, index) => {
        draftState.sessions.push(
          lensBinding({ sessionId, source, prepared: prepared[index]!, at, relaunchOf: null })
        )
      })
      input.persist?.(draftState, structuredClone(record))
    })
  } catch (error) {
    await stopLaunched()
    throw error
  }
  return record
}

/**
 * Accepts a lens's report from its bound session only. A blocked report is kept for the
 * orchestrator but its findings never enter the ledger; the barrier signal fires once every lens
 * has reported.
 */
export async function recordLensReport(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: { stageId?: string; report: LensReport },
  caller: PipelineCaller
): Promise<Workstream> {
  const sessionId = caller.agentSessionId
  if (sessionId === null) {
    throw workstreamError('caller_not_allowed', 'Unverified callers cannot record lens reports.')
  }
  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)
  const located = roundBySession(state, sessionId)
  const lensId = located
    ? Object.keys(located.round.lenses).find(
        (key) => located.round.lenses[key]?.sessionId === sessionId
      )
    : undefined
  const binding = state.sessions.findLast(
    (session) => session.sessionId === sessionId && session.role === 'check'
  )
  if (!located || lensId === undefined || !binding) {
    throw workstreamError(
      'caller_not_allowed',
      'Only the session bound to a lens of this stage can report for it.'
    )
  }
  if (isAuthor(workstream, sessionId) || binding.taintedAsAuthor) {
    throw workstreamError(
      'verdict_from_author',
      `Session ${sessionId} is an author and cannot record a lens report.`
    )
  }
  const { report } = params
  if (report.lensId !== lensId) {
    throw lensRoundError(
      'lens_mismatch',
      `Session ${sessionId} is bound to lens ${lensId}, not ${report.lensId}.`,
      'invalid_argument'
    )
  }
  if (located.round.lenses[lensId]?.status !== 'running') {
    throw lensRoundError('lens_not_running', `Lens ${lensId} is not awaiting a report.`)
  }
  const prefix = lensSpecFor(stage, lensId)?.idPrefix
  const stray = report.findings.find((finding) => prefix && !finding.id.startsWith(prefix))
  if (stray) {
    throw lensRoundError(
      'finding_id_prefix',
      `Finding id ${stray.id} must start with ${prefix}.`,
      'invalid_argument'
    )
  }

  const blocked = isBlockedReport(report)
  const stored: LensReport = {
    ...report,
    sessionId,
    findings: report.findings.map((finding) => ({ ...finding, lensId }))
  }
  const updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftState = requireDraftStage(draft, run.id, stage.id)
    const owner = requireDraftRound(draftState, located)
    const lens = owner.round.lenses[lensId]
    if (!lens || lens.sessionId !== sessionId || lens.status !== 'running') {
      throw lensRoundError('lens_not_running', `Lens ${lensId} is not awaiting a report.`)
    }
    const tainted = draftState.sessions.some(
      (session) => session.sessionId === sessionId && session.taintedAsAuthor
    )
    if (tainted || isAuthor(draft, sessionId)) {
      throw workstreamError(
        'verdict_from_author',
        `Session ${sessionId} is an author and cannot record a lens report.`
      )
    }
    lens.status = blocked ? 'blocked' : 'reported'
    lens.report = stored
    if (!blocked) {
      draft.rulingsLedger = mergeFindings(
        draft.rulingsLedger ?? [],
        stage.id,
        owner.origin,
        owner.round.round,
        stored.findings
      )
    }
    draft.pipelineRun!.updatedAt = new Date(ctx.now()).toISOString()
  })

  const roundNumber = located.round.round
  const subject = `${stage.id}:${roundNumber}:${lensId}`
  emitSignal(
    ctx,
    workstreamId,
    'stage-lens-reported',
    subject,
    `Lens ${lensId} reported for ${stage.name} round ${roundNumber}`,
    false
  )
  if (blocked) {
    emitSignal(
      ctx,
      workstreamId,
      'stage-lens-blocked',
      subject,
      `Lens ${lensId} is blocked in ${stage.name} round ${roundNumber}; relaunch it`,
      false
    )
  }
  const after = updated.pipelineRun?.stages[stage.id]
  const afterRound = after ? roundBySession(after, sessionId) : null
  if (
    afterRound &&
    Object.values(afterRound.round.lenses).every((lens) => lens.status === 'reported')
  ) {
    emitSignal(
      ctx,
      workstreamId,
      'stage-round-ready-for-rulings',
      `${stage.id}:${roundNumber}`,
      `Every lens reported for ${stage.name} round ${roundNumber}; rulings are due`,
      false
    )
  }
  return updated
}

/**
 * Replaces a blocked (or dead) lens's session, drawing on the stage's relaunch budget. When the
 * budget is spent it files the relaunches-exhausted decision instead. The launch inputs come from
 * `params.launch` or, failing that, the ones `startLensRound` stored on the round record.
 */
export async function relaunchLens(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: RoundSelector & { stageId?: string; lensId: string; launch?: LensRoundSource },
  caller: PipelineCaller
): Promise<Workstream> {
  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  assertOrchestrator(workstream, caller)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)
  const located = requireRound(state, params, stage.name)
  const { lensId } = params
  const lens = located.round.lenses[lensId]
  if (!lens) {
    throw lensRoundError('lens_not_found', `Lens ${lensId} is not part of this round.`, 'not_found')
  }
  const previousSessionId = lens.sessionId
  if (lens.status === 'reported') {
    throw lensRoundError('lens_already_reported', `Lens ${lensId} already reported.`)
  }
  if (
    lens.status === 'running' &&
    previousSessionId !== null &&
    (await ctx.deps.isSessionAlive(previousSessionId))
  ) {
    throw lensRoundError('lens_still_running', `Lens ${lensId} is still running.`)
  }
  const source = params.launch ?? sourceFromRound(workstream, stage, located.round)
  if (state.relaunches >= effectiveRelaunches(stage, state)) {
    if (!findUnsettledStageDecision(workstream, run.id, stage.id, 'relaunches-exhausted')) {
      await fileRelaunchesExhausted(
        ctx,
        workstream,
        run,
        stage,
        state,
        source?.member.workspaceKey ?? null
      )
    }
    throw workstreamError(
      'relaunches_exhausted',
      `${stage.name} has exhausted its ${effectiveRelaunches(stage, state)} allowed relaunches.`
    )
  }
  const spec = source?.lenses.find((candidate) => candidate.id === lensId)
  if (!source || !spec) {
    throw lensRoundError(
      'lens_launch_context_missing',
      'The launch inputs for this round were not stored; pass `launch`.'
    )
  }
  const prepared = await prepareLensLaunch(ctx, {
    workstream,
    run,
    stage,
    state,
    source,
    lens: spec
  })
  const sessionId = await launchLensSession(ctx, { workstream, stage, source, ...prepared })
  const at = new Date(ctx.now()).toISOString()
  try {
    const updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftState = requireDraftStage(draft, run.id, stage.id)
      const draftLens = requireDraftRound(draftState, located).round.lenses[lensId]
      if (
        !draftLens ||
        draftLens.status === 'reported' ||
        draftLens.sessionId !== previousSessionId
      ) {
        throw lensRoundError('lens_round_changed', `Lens ${lensId} changed during the relaunch.`)
      }
      if (draftState.relaunches >= effectiveRelaunches(stage, draftState)) {
        throw workstreamError('relaunches_exhausted', `${stage.name} has no relaunches left.`)
      }
      draftState.relaunches += 1
      draftLens.relaunches += 1
      draftLens.sessionId = sessionId
      draftLens.status = 'running'
      draftLens.report = null
      for (const binding of draftState.sessions) {
        if (binding.sessionId === previousSessionId && binding.endedAt === null) {
          binding.endedAt = at
        }
      }
      draftState.sessions.push(
        lensBinding({ sessionId, source, prepared, at, relaunchOf: previousSessionId })
      )
    })
    if (previousSessionId !== null) {
      await ctx.deps.stopSession(previousSessionId).catch(() => undefined)
    }
    return updated
  } catch (error) {
    await ctx.deps.stopSession(sessionId).catch(() => undefined)
    throw error
  }
}
