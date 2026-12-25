import { handoffItemProblem, handoffResourceItem } from '@quirky/plugin-sdk/handoff'
import { z } from 'zod'
import type { PipelineStage } from '../domain/pipeline-schema'
import { attemptKey } from '../replay/stage-records'
import type { EffectSettlement, StoredEffect } from './effect-receipt-rows'
import type { PipelineRunRecord } from './run-state'
import { STAGE_LAUNCH, type StageLaunchIntent } from './stage-launch-intent'
import {
  fileLaunchDecision,
  unmovedRun,
  type FiledLaunchDecision,
  type StageLaunchDeps
} from './stage-launch-preparation'
import { refusedCopyBody, START_ASK_LIMIT, unconfirmedStartBody } from './unconfirmed-start'

export const COPIES_UNCONFIRMED =
  "Quirky couldn't confirm that every exact copy this agent would get is allowed."

/**
 * Whether a saved launch may be sent again with the exact copies in its text. A repeat can be the
 * first time that an agent gets them, so what was allowed when it was saved is not enough.
 */
export async function checkLaunchCopies(
  { handoffs }: Pick<StageLaunchDeps, 'handoffs'>,
  run: PipelineRunRecord,
  { copies = [], request: { memberKey } }: StageLaunchIntent
): Promise<'allowed' | 'refused' | 'unknown'> {
  const answers = await Promise.all(
    copies.map(async (copy) => {
      const ref = { ...copy, required: true }
      const found = await handoffs.readResource?.(ref, { run, memberKey }).catch(() => null)
      const problem = handoffItemProblem(handoffResourceItem('copy', ref, found ?? null), null)
      if (problem === null) {
        return 'allowed'
      }
      return problem === 'grant_unknown' ? 'unknown' : 'refused'
    })
  )
  if (answers.includes('refused')) {
    return 'refused'
  }
  return answers.includes('unknown') ? 'unknown' : 'allowed'
}

type HoldDeps = Pick<StageLaunchDeps, 'runs' | 'scope' | 'nowIso'>

/** What a receipt says while its launch isn't sent again, so whoever reads the run learns why. */
export function settledAsCopiesUnconfirmed({ request }: StageLaunchIntent): EffectSettlement {
  return {
    operationId: request.operationId,
    kind: STAGE_LAUNCH,
    status: 'unknown',
    result: { code: 'copies_unconfirmed', reason: COPIES_UNCONFIRMED }
  }
}

export function isHeldByCopies(launch: StoredEffect | null): boolean {
  return z.object({ code: z.literal('copies_unconfirmed') }).safeParse(launch?.result).success
}

/** The start can be an earlier stage's, which `run` gave up. */
function askAboutStart(
  deps: HoldDeps,
  run: PipelineRunRecord,
  current: PipelineStage,
  { stageId, request: { operationId } }: StageLaunchIntent,
  bodyOf: (asked: PipelineStage, hasReported: boolean) => string,
  copiesRefused?: true
): Promise<FiledLaunchDecision> {
  const asked = run.definition.stages.find(({ id }) => id === stageId) ?? current
  // its agent may have reported while the copies were read, and that doesn't move the run.
  const start = deps.runs.getRun(run.projectKey, run.runId)?.stages[stageId]?.startingHandoff
  const hasReported = start?.id === attemptKey(run.runId, operationId) && start.reported === true
  return fileLaunchDecision(
    deps,
    run,
    current,
    'handoff-paused',
    bodyOf(asked, hasReported),
    ['start_not_confirmed'],
    { startAsked: { stageId, launch: operationId, ...(copiesRefused ? { copiesRefused } : {}) } }
  )
}

/** The text goes once the owner is asked, because without it nothing can look for that agent. */
export function askAboutRefusedCopies(
  deps: HoldDeps,
  run: PipelineRunRecord,
  current: PipelineStage,
  intent: StageLaunchIntent
): Promise<FiledLaunchDecision> {
  return askAboutStart(deps, run, current, intent, refusedCopyBody, true)
}

/**
 * Counts a try that could not confirm a given-up start's copies. After the last one the owner is
 * asked, since a copy whose owner never answers would keep the next stage from its agent for good.
 */
export async function holdGivenUpStart(
  deps: HoldDeps,
  seen: PipelineRunRecord,
  current: PipelineStage,
  intent: StageLaunchIntent
): Promise<FiledLaunchDecision> {
  const run = unmovedRun(deps.runs, seen, current)
  const givenUp = run.stages[intent.stageId]?.givenUpStart
  const tries = Math.min((givenUp?.copyTries ?? 0) + 1, START_ASK_LIMIT)
  if (givenUp) {
    givenUp.copyTries = tries
  }
  // The revision stays, as for any other ask.
  deps.runs.commitRun(run, run.revision, { settle: settledAsCopiesUnconfirmed(intent) })
  if (tries < START_ASK_LIMIT) {
    throw new Error('stage_launch_held:copies_unconfirmed')
  }
  return askAboutStart(deps, run, current, intent, (asked, hasReported) =>
    unconfirmedStartBody(asked, COPIES_UNCONFIRMED, hasReported)
  )
}
