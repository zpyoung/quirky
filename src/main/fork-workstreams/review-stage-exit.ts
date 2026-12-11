import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import { stageDecisionFloor } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  Finding,
  GateRecord,
  LedgerEntry,
  LensRoundRecord,
  ReviewRunState,
  Severity
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineRun,
  PipelineStage,
  StageDecisionMeta,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { lensRoundError, requireDraftStage } from './lens-round-locate'
import { finishStageGatePassed } from './pipeline-advance-ops'
import { emitSignal, requireActiveStage, type PipelineRuntimeContext } from './pipeline-context'
import {
  buildStageDecisionQuestion,
  findStageAndState,
  findUnsettledStageDecision
} from './pipeline-stage-helpers'
import {
  buildReviewCriteria,
  persistReviewRound,
  resolveReviewTarget,
  reviewedHeads,
  reviewRoundRanges
} from './review-stage-round-inputs'
import { REVIEW_STAGE_DEPS, type ReviewStageDeps } from './review-stage-ops'
import {
  fixedFindingRounds,
  needsFixPacket,
  openAccepted,
  effectiveSeverity
} from './rulings-ledger'

/** Reason the engine reports when `requestAdvance` is refused on a Review stage that is not clean. */
export const REVIEW_NOT_CLEAN_REASON = 'review_not_clean'

const SEVERITY_RANK: Record<Severity, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 }
const IN_FLIGHT_PACKET_STATUSES: ReadonlySet<string> = new Set(['pending', 'running', 'accepted'])
const BROKEN_PACKET_STATUSES: ReadonlySet<string> = new Set(['stopped', 'superseded', 'dropped'])
const RECURRENCE_SPAN = 3

type ReviewView = { stage: PipelineStage; state: StageRunState; review: ReviewRunState }

function reviewView(run: PipelineRun, stageId: string): ReviewView | null {
  const found = findStageAndState(run, stageId)
  if (!found || found.stage.kind !== 'review' || !found.stage.review || !found.state.review) {
    return null
  }
  return { stage: found.stage, state: found.state, review: found.state.review }
}

function isRoundSettled(round: LensRoundRecord): boolean {
  return round.rulingsComplete && Object.values(round.lenses).every((l) => l.status === 'reported')
}

function openAcceptedFor(workstream: Workstream, stageId: string, review: ReviewRunState) {
  return openAccepted(workstream.rulingsLedger ?? [], stageId, fixedFindingRounds(review.rounds))
}

function highestSeverity(entries: readonly LedgerEntry[]): Severity | null {
  let highest: Severity | null = null
  for (const entry of entries) {
    const severity = effectiveSeverity(entry)
    if (highest === null || SEVERITY_RANK[severity] > SEVERITY_RANK[highest]) {
      highest = severity
    }
  }
  return highest
}

/** The latest gate of every member that has one; a stage with no gate at all is not green. */
function latestGatesGreen(review: ReviewRunState): boolean {
  const latest = new Map<string, GateRecord>()
  for (const gate of [review.entryGate, ...review.gates]) {
    if (gate) {
      latest.set(gate.memberKey, gate)
    }
  }
  return latest.size > 0 && [...latest.values()].every((gate) => gate.result === 'passed')
}

/**
 * Whether a Review stage may pass: the latest round is fully ruled and dispatched no fix packet,
 * nothing accepted and still open is above the stage threshold, and every member's latest gate is
 * green. The engine refuses `requestAdvance` with `review_not_clean` while this is false.
 */
export function isReviewClean(workstream: Workstream, stageId: string): boolean {
  const run = workstream.pipelineRun
  const view = run ? reviewView(run, stageId) : null
  const config = view?.stage.review
  const round = view?.review.rounds.at(-1)
  if (!view || !config || !round || !isRoundSettled(round) || round.fixPackets.length > 0) {
    return false
  }
  const open = highestSeverity(openAcceptedFor(workstream, stageId, view.review))
  const withinThreshold = open === null || SEVERITY_RANK[open] <= SEVERITY_RANK[config.threshold]
  return withinThreshold && latestGatesGreen(view.review)
}

function findingsByKey(round: LensRoundRecord | undefined, acceptedIds: ReadonlySet<string>) {
  const byKey = new Map<string, Finding>()
  for (const lens of Object.values(round?.lenses ?? {})) {
    for (const finding of lens.report?.findings ?? []) {
      if (acceptedIds.has(finding.id) && finding.location !== null) {
        byKey.set(`${finding.category}\u0000${finding.location}`, finding)
      }
    }
  }
  return byKey
}

/** Findings accepted in this round and in both rounds before it, matched on category and location. */
function recurringFindings(
  workstream: Workstream,
  stageId: string,
  review: ReviewRunState,
  roundNumber: number
): Finding[] {
  if (roundNumber < RECURRENCE_SPAN) {
    return []
  }
  const acceptedIds = new Set(
    (workstream.rulingsLedger ?? [])
      .filter((entry) => entry.stageId === stageId && needsFixPacket(entry))
      .map((entry) => entry.finding.id)
  )
  const inRound = (n: number) =>
    findingsByKey(
      review.rounds.find((round) => round.round === n),
      acceptedIds
    )
  const earlier = inRound(roundNumber - 1)
  const earliest = inRound(roundNumber - 2)
  return [...inRound(roundNumber)].flatMap(([key, finding]) =>
    earlier.has(key) && earliest.has(key) ? [finding] : []
  )
}

async function fileReviewRoundCap(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  run: PipelineRun,
  view: ReviewView,
  round: number,
  openSeverity: Severity | null,
  cap: number
): Promise<void> {
  const meta: StageDecisionMeta = {
    kind: 'round-cap',
    pipelineRunId: run.id,
    stageId: view.stage.id,
    round,
    sessionId: null,
    skill: null,
    degradedFrom: [],
    memberKeys: Object.keys(view.review.stageStartByMember)
  }
  const floor = stageDecisionFloor(view.stage, meta, openSeverity)
  await ctx.deps.decisions.fileForPipeline(workstream.id, {
    question: buildStageDecisionQuestion({
      kind: 'round-cap',
      stage: view.stage,
      state: view.state,
      effectiveRoundsCount: cap
    }),
    options: optionsForStageDecision('round-cap'),
    ...(floor ? { floor } : {}),
    stage: meta
  })
  await ctx.deps.workstreams.mutate(workstream.id, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[view.stage.id]
    if (draftRun && draftRun.id === run.id && draftState) {
      draftState.status = 'waiting-on-you'
      draftRun.updatedAt = new Date(ctx.now()).toISOString()
    }
  })
}

async function openNextRound(
  ctx: PipelineRuntimeContext,
  deps: ReviewStageDeps,
  workstream: Workstream,
  run: PipelineRun,
  view: ReviewView,
  previous: LensRoundRecord
): Promise<void> {
  const { stage, review } = view
  const config = stage.review
  const memberKeys = Object.keys(review.stageStartByMember)
  const primaryKey = previous.launch?.memberKey ?? memberKeys.at(0)
  const keys = primaryKey ? [primaryKey, ...memberKeys.filter((key) => key !== primaryKey)] : []
  const resolved = await Promise.all(
    keys.map((memberKey) => resolveReviewTarget(ctx, workstream, memberKey))
  )
  const targets = resolved.flatMap((target) => (target ? [target] : []))
  const [primary, ...others] = targets
  if (!config || !primary || targets.length < keys.length) {
    throw lensRoundError(
      'review_member_unavailable',
      `${stage.name} cannot read the member it is reviewing.`
    )
  }
  const full =
    !config.closureRounds ||
    previous.fixPackets.some((packet) => BROKEN_PACKET_STATUSES.has(packet.record.status))
  const criteria = await buildReviewCriteria(ctx, workstream, run, stage)
  const ranges = await reviewRoundRanges({
    read: deps.readMergeBase,
    branchBase: workstream.branchBase,
    primary,
    others,
    stageStartByMember: review.stageStartByMember,
    previousHeads: full ? null : reviewedHeads(previous, primary.member.workspaceKey)
  })
  await deps.startLensRound(ctx, {
    wsId: workstream.id,
    stageId: stage.id,
    lenses: config.lenses,
    round: previous.round + 1,
    mode: full ? 'full' : 'closure',
    ...ranges,
    depth: 'deep',
    criteria,
    owner: 'review',
    persist: persistReviewRound
  })
}

async function evaluateRound(
  ctx: PipelineRuntimeContext,
  deps: ReviewStageDeps,
  wsId: string,
  stageId: string
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const { run } = requireActiveStage(workstream, stageId)
  const view = reviewView(run, stageId)
  const round = view?.review.rounds.at(-1)
  const config = view?.stage.review
  if (!view || !config) {
    throw lensRoundError(
      'review_stage_invalid',
      `Stage "${stageId}" is not a running review stage.`,
      'invalid_argument'
    )
  }
  if (!round || !isRoundSettled(round)) {
    throw lensRoundError('review_round_not_ready', 'The latest review round still awaits rulings.')
  }
  if (round.fixPackets.some((packet) => IN_FLIGHT_PACKET_STATUSES.has(packet.record.status))) {
    throw lensRoundError('review_fix_batch_pending', 'The round still has fix packets in flight.')
  }
  if (!latestGatesGreen(view.review)) {
    throw lensRoundError('review_gate_not_green', 'The fix batch gate is not green.')
  }
  if (findUnsettledStageDecision(workstream, run.id, stageId, 'round-cap')) {
    return
  }

  const open = openAcceptedFor(workstream, stageId, view.review)
  const clean = isReviewClean(workstream, stageId)
  const at = new Date(ctx.now()).toISOString()
  await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftState = requireDraftStage(draft, run.id, stageId)
    if (draftState.review?.rounds.at(-1)?.round !== round.round) {
      throw lensRoundError('review_round_changed', 'The review rounds changed during evaluation.')
    }
    draft.activity.push({
      at,
      kind: 'stage-review-round-closed',
      summary: `${view.stage.name} round ${round.round} closed (${open.length} accepted finding(s) open)`,
      subject: `${stageId}:${round.round}`
    })
    if (draft.pipelineRun) {
      draft.pipelineRun.updatedAt = at
    }
  })

  if (clean) {
    await finishStageGatePassed(ctx, wsId, view.stage)
    return
  }
  for (const finding of recurringFindings(workstream, stageId, view.review, round.round)) {
    emitSignal(
      ctx,
      wsId,
      'stage-finding-recurring',
      `${stageId}:${finding.category}:${finding.location}:r${round.round}`,
      `${finding.id} (${finding.category} at ${finding.location}) was accepted in rounds ${round.round - 2}, ${round.round - 1} and ${round.round} of ${view.stage.name}`,
      false
    )
  }
  const cap = config.roundCap + view.state.extraRounds
  if (round.round >= cap) {
    await fileReviewRoundCap(ctx, workstream, run, view, round.round, highestSeverity(open), cap)
    return
  }
  await openNextRound(ctx, deps, workstream, run, view, round)
}

/**
 * Closes a review round once its rulings are in and its fix batch (if any) has merged green:
 * passes the stage when clean, files the round-cap decision at the cap (a floor decision while an
 * accepted HIGH or CRITICAL is open), and otherwise opens the next round, in closure mode unless
 * a fix packet strayed.
 */
export async function evaluateReviewRound(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  deps: ReviewStageDeps = REVIEW_STAGE_DEPS
): Promise<void> {
  const key = `review-exit:${wsId}:${stageId}`
  if (ctx.inFlightAdvances.has(key)) {
    return
  }
  ctx.inFlightAdvances.add(key)
  try {
    await evaluateRound(ctx, deps, wsId, stageId)
  } finally {
    ctx.inFlightAdvances.delete(key)
  }
}
