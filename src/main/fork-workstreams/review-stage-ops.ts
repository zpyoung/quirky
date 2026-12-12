import type {
  GateCacheEntry,
  GateRecord,
  ReviewStageConfig
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { PipelineRun } from '../../shared/fork-workstreams/workstream-pipeline-types'
import { startLensRound } from './lens-round'
import { lensRoundError, requireDraftStage } from './lens-round-locate'
import { emitSignal, type PipelineRuntimeContext } from './pipeline-context'
import { cleanTreeHash, lookupCache } from './pipeline-gate-cache'
import { runGateCommands } from './pipeline-gate-commands'
import { createUlid } from './pipeline-gate-git'
import { findStageAndState } from './pipeline-stage-helpers'
import {
  buildReviewCriteria,
  emptyReviewState,
  persistReviewRound,
  resolveReviewTargets,
  readMergeBase,
  reviewRoundRanges,
  type ReviewTarget
} from './review-stage-round-inputs'
import { workstreamError } from './workstream-escalation-port'

/** Seams for the git and process work an entry gate does, so tests can run without either. */
export type ReviewStageDeps = {
  runGateCommands: typeof runGateCommands
  cleanTreeHash: typeof cleanTreeHash
  startLensRound: typeof startLensRound
  readMergeBase: typeof readMergeBase
}

export const REVIEW_STAGE_DEPS: ReviewStageDeps = {
  runGateCommands,
  cleanTreeHash,
  startLensRound,
  readMergeBase
}

type EntryGateOutcome = { record: GateRecord; cacheUpdates: Record<string, GateCacheEntry> }

function entryRecord(
  ctx: PipelineRuntimeContext,
  target: ReviewTarget,
  base: string,
  commands: string[],
  fields: Pick<GateRecord, 'result' | 'via' | 'ciRunUrl' | 'failedCommand' | 'outputTail'>
): GateRecord {
  return {
    id: createUlid(ctx.now()),
    kind: 'entry',
    memberKey: target.member.workspaceKey,
    base,
    head: target.head,
    commands,
    ...fields,
    at: new Date(ctx.now()).toISOString()
  }
}

/** A passed result from the cache when every command already passed on this exact clean tree. */
function cachedEntryGate(
  ctx: PipelineRuntimeContext,
  run: PipelineRun,
  target: ReviewTarget,
  base: string,
  commands: string[],
  treeHash: string
): GateRecord | null {
  const entries = commands.map((command) => lookupCache(run, treeHash, command))
  if (entries.some((entry) => entry === null)) {
    return null
  }
  const first = entries.at(0)
  return entryRecord(ctx, target, base, commands, {
    result: 'passed',
    via: first?.via ?? 'local',
    ciRunUrl: first?.ciRunUrl ?? null,
    failedCommand: null,
    outputTail: null
  })
}

async function runEntryGate(
  ctx: PipelineRuntimeContext,
  deps: ReviewStageDeps,
  run: PipelineRun,
  config: ReviewStageConfig,
  target: ReviewTarget,
  base: string,
  treeHash: string
): Promise<EntryGateOutcome> {
  const { entryGate } = config
  const commands = entryGate.command ? [entryGate.command] : []
  if (entryGate.ci === null) {
    const cached = cachedEntryGate(ctx, run, target, base, commands, treeHash)
    if (cached) {
      return { record: cached, cacheUpdates: {} }
    }
  }
  const memberKey = target.member.workspaceKey
  const release = ctx.deps.gateRunner.lease.tryAcquire(memberKey)
  if (!release) {
    return {
      record: entryRecord(ctx, target, base, commands, {
        result: 'check-error',
        via: 'local',
        ciRunUrl: null,
        failedCommand: null,
        outputTail: 'Another gate is already running on this member.'
      }),
      cacheUpdates: {}
    }
  }
  try {
    return await deps.runGateCommands({
      repoPath: target.path,
      memberKey,
      kind: 'entry',
      base,
      commands,
      ci: entryGate.ci,
      timeoutSeconds: entryGate.timeoutSeconds,
      head: target.head,
      cache: run.gateCache,
      now: () => new Date(ctx.now()),
      ...(target.member.branch ? { remote: 'origin', branch: target.member.branch } : {})
    })
  } finally {
    release()
  }
}

function describeFailure(records: GateRecord[]): string {
  const failed = records.find((record) => record.result !== 'passed')
  if (!failed) {
    return ''
  }
  const command = failed.failedCommand ? ` (${failed.failedCommand})` : ''
  return `${failed.result}${command} on ${failed.memberKey}`
}

/**
 * Opens a Review stage: records where it started on each member, runs the entry gate on each
 * changed member's clean HEAD (reusing a cached pass for the same tree), and only on green starts
 * lens round 1 over every changed member. A dirty member, or a red or check-error gate, holds the
 * stage and wakes the orchestrator; calling this again re-checks while no round exists. Owns the
 * stage's open transition itself.
 */
export async function openReviewStage(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  deps: ReviewStageDeps = REVIEW_STAGE_DEPS
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const run = workstream.pipelineRun
  if (!run || run.status !== 'running') {
    return
  }
  const found = findStageAndState(run, stageId)
  const config = found?.stage.review
  if (!found || found.stage.kind !== 'review' || !config) {
    throw lensRoundError(
      'review_stage_invalid',
      `Stage "${stageId}" is not a review stage.`,
      'invalid_argument'
    )
  }
  const { stage, state } = found
  if (
    state.status === 'passed' ||
    state.status === 'skipped' ||
    (state.review?.rounds.length ?? 0) > 0
  ) {
    return
  }

  const targets = await resolveReviewTargets(ctx, workstream, run)
  const heads = Object.fromEntries(
    targets.map((target): [string, string] => [target.member.workspaceKey, target.head])
  )
  const openedAt = new Date(ctx.now()).toISOString()
  const opened = await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[stage.id]
    if (
      !draftRun ||
      draftRun.id !== run.id ||
      draftRun.status !== 'running' ||
      !draftState ||
      draftState.status === 'passed' ||
      draftState.status === 'skipped'
    ) {
      throw workstreamError('stage_not_open', `Stage "${stage.id}" can no longer be opened.`)
    }
    draftRun.currentStageId = stage.id
    if (draftState.status === 'waiting') {
      draftState.status = 'open'
    }
    draftState.openedAt ??= openedAt
    if (Object.keys(draftState.startingCommitByMember).length === 0) {
      draftState.startingCommitByMember = heads
    }
    const review = draftState.review ?? emptyReviewState()
    for (const [memberKey, head] of Object.entries(heads)) {
      review.stageStartByMember[memberKey] ??= head
    }
    draftState.review = review
    draftRun.updatedAt = openedAt
  })

  const openedRun = opened.pipelineRun ?? run
  const stageStart = openedRun.stages[stage.id]?.review?.stageStartByMember ?? {}
  const primaryKey = Object.keys(stageStart).find((key) => key in heads)
  const primary = targets.find((target) => target.member.workspaceKey === primaryKey)
  if (!primary) {
    emitSignal(
      ctx,
      wsId,
      'stage-gate-failed',
      `${stage.id}:entry:${openedAt}`,
      `${stage.name} has no local git member to review, so no lens round can start`,
      false
    )
    return
  }

  const clean: { target: ReviewTarget; treeHash: string }[] = []
  const dirty: ReviewTarget[] = []
  for (const target of targets) {
    const treeHash = await deps.cleanTreeHash(target.path)
    if (treeHash === null) {
      dirty.push(target)
    } else {
      clean.push({ target, treeHash })
    }
  }
  if (dirty.length > 0) {
    emitSignal(
      ctx,
      wsId,
      'stage-gate-failed',
      `${stage.id}:entry:${openedAt}`,
      `${stage.name} cannot start: ${dirty.map((target) => target.member.workspaceKey).join(', ')} has uncommitted changes, so the entry gate would not match the reviewed HEAD. Commit first, then open the stage again; no gate ran and no lens round started`,
      false
    )
    return
  }

  const outcomes: EntryGateOutcome[] = []
  for (const { target, treeHash } of clean) {
    const base = stageStart[target.member.workspaceKey] ?? target.head
    outcomes.push(await runEntryGate(ctx, deps, openedRun, config, target, base, treeHash))
  }
  const records = outcomes.map((outcome) => outcome.record)
  const representative = records.find((record) => record.result !== 'passed') ?? records.at(0)
  const cacheUpdates: Record<string, GateCacheEntry> = {}
  for (const outcome of outcomes) {
    Object.assign(cacheUpdates, outcome.cacheUpdates)
  }
  const race = { lost: false }
  await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftState = requireDraftStage(draft, run.id, stage.id)
    const review = draftState.review
    const draftRun = draft.pipelineRun
    if (!review || !draftRun || review.rounds.length > 0) {
      race.lost = true
      return
    }
    review.entryGate = representative ?? null
    review.gates = [
      ...review.gates.filter((gate) => gate.kind !== 'entry'),
      ...records.filter((record) => record !== representative)
    ]
    draftRun.gateCache = { ...draftRun.gateCache, ...cacheUpdates }
    draftRun.updatedAt = new Date(ctx.now()).toISOString()
  })
  if (race.lost) {
    return
  }
  if (records.some((record) => record.result !== 'passed')) {
    emitSignal(
      ctx,
      wsId,
      'stage-gate-failed',
      `${stage.id}:entry:${openedAt}`,
      `${stage.name} entry gate is not green (${describeFailure(records)}); no lens round started`,
      false
    )
    return
  }

  const { workstream: current } = ctx.deps.workstreams.get(wsId)
  const criteria = await buildReviewCriteria(ctx, current, current.pipelineRun ?? run, stage)
  const ranges = await reviewRoundRanges({
    read: deps.readMergeBase,
    branchBase: current.branchBase,
    primary,
    others: targets.filter((target) => target !== primary),
    stageStartByMember: stageStart,
    previousHeads: null
  })
  await deps.startLensRound(ctx, {
    wsId,
    stageId: stage.id,
    lenses: config.lenses,
    round: 1,
    mode: 'full',
    ...ranges,
    depth: 'deep',
    criteria,
    owner: 'review',
    persist: persistReviewRound
  })
}
