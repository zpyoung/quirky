import {
  redactObjectiveExplanation,
  shownAgentQuestion,
  shownPauseDetail,
  type AdaptiveIterationDetail
} from '../../shared/fork-loops/adaptive-iteration-detail'
import type { IterationDetail } from '../../shared/fork-loops/api'
import type { LoopBudgetSummary } from '../../shared/fork-loops/loop-budget-report'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import type { LoopOwnerDecisionsView } from '../../shared/fork-loops/loop-owner-decision'
import { LOOP_RECENT_ITERATIONS_LIMIT, type LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopDriver } from './loop-driver'
import type { LoopDriverDeps } from './loop-driver-types'
import type { LoopStore } from './loop-store'

/** What clients see of a loop: its stored row plus what its driver is doing right now. */
export function loopSnapshotOf(args: {
  loop: StoredLoop
  store: Pick<LoopStore, 'listIterations' | 'listDecisions' | 'listQueue'>
  driver: Pick<LoopDriver, 'current' | 'unverifiableSince'> | undefined
  warnings: string[] | undefined
  ownerDecisions?: LoopOwnerDecisionsView
  budget?: LoopBudgetSummary
}): LoopSnapshot {
  const { loop, store, driver, warnings, ownerDecisions, budget } = args
  const iterations = store.listIterations(loop.id, { limit: LOOP_RECENT_ITERATIONS_LIMIT })
  const marker =
    loop.state === 'paused' &&
    (loop.pauseReason === 'agent-blocked' || loop.pauseReason === 'agent-decide')
      ? iterations.at(-1)?.markers.find((m) => m.kind === 'blocked' || m.kind === 'decide')
      : undefined
  const current = driver?.current()
  const unverifiableSince = driver?.unverifiableSince() ?? null
  const pauseDetail = shownPauseDetail(loop)
  const decision = loop.objective ? store.listDecisions(loop.id, 1).at(-1) : undefined
  return {
    id: loop.id,
    worktreeId: loop.worktreeId,
    name: loop.name,
    agent: loop.agent,
    preset: loop.preset,
    config: loop.config,
    state: loop.state,
    ...(loop.pauseReason ? { pauseReason: loop.pauseReason } : {}),
    ...(pauseDetail ? { pauseDetail } : {}),
    ...(!loop.detached && loop.tabId && loop.paneKey
      ? { tab: { tabId: loop.tabId, paneKey: loop.paneKey } }
      : {}),
    iterationsCompleted: loop.iterationsCompleted,
    ...(current ? { currentIteration: current } : {}),
    detached: loop.detached,
    skippedTicks: loop.skippedTicks,
    activeMs: loop.activeMs,
    ...(loop.costUsd === null ? {} : { costUsd: loop.costUsd }),
    ...(loop.nextIterationAt === null ? {} : { nextIterationAt: loop.nextIterationAt }),
    ...(unverifiableSince === null ? {} : { unverifiableSince }),
    ...(marker && marker.kind !== 'done'
      ? {
          pendingQuestion: {
            kind: marker.kind,
            text: shownAgentQuestion(loop.config, marker.text ?? '')
          }
        }
      : {}),
    queue: store.listQueue(loop.id).map((item) => ({
      id: item.id,
      position: item.position,
      body: item.body,
      state: item.state
    })),
    recentIterations: iterations.map((row) => ({
      n: row.n,
      attempt: row.attempt,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      endReason: row.endReason,
      checkPass: row.check ? row.check.pass : null,
      evaluatorVerdict: row.evaluator?.verdict ?? null,
      added: row.diff?.added ?? null,
      removed: row.diff?.removed ?? null,
      costUsd: row.costUsd
    })),
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
    ...(loop.objective
      ? {
          objective: {
            revision: loop.objective.revision,
            ...(decision
              ? {
                  decision: {
                    at: decision.at,
                    explanation: redactObjectiveExplanation(decision.explanation)
                  }
                }
              : {})
          }
        }
      : {}),
    revisions: loop.revisions,
    ...(ownerDecisions ? { ownerDecisions } : {}),
    ...(budget ? { budget } : {})
  }
}

/** What clients see of an iteration; null while it runs. */
export function finishedIterationOf(
  row: StoredIteration,
  goal: AdaptiveIterationDetail | undefined,
  config: StoredLoop['config']
): IterationDetail | null {
  if (row.endedAt === null || row.endReason === null) {
    return null
  }
  return {
    n: row.n,
    attempt: row.attempt,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    endReason: row.endReason,
    check: row.check,
    evaluator: row.evaluator,
    diff: row.diff,
    treeBefore: row.treeBefore,
    treeAfter: row.treeAfter,
    costUsd: row.costUsd,
    markers: row.markers.map((marker) =>
      marker.text === undefined
        ? marker
        : { ...marker, text: shownAgentQuestion(config, marker.text) }
    ),
    protectedPathHits: row.protectedPathHits,
    checkpointCommit: row.checkpointCommit,
    ...(row.queueClaim === null ? {} : { queueClaim: row.queueClaim }),
    outputTail: row.outputTail,
    ...(goal ? { adaptive: goal } : {})
  }
}

/** Reads once what a loop's iterations inherited and were advised, and answers for each of them. */
export function handoffAndAdviceIn(
  { handoffs, referee }: Pick<LoopDriverDeps, 'handoffs' | 'referee'>,
  loopId: string
): (iteration: LoopAttempt) => Pick<IterationDetail, 'handoff' | 'referee'> {
  const manifests = handoffs.records.list(loopId)
  const advice = referee?.records.list(loopId) ?? []
  return ({ n, attempt }) => {
    const isSame = (entry: LoopAttempt): boolean => entry.n === n && entry.attempt === attempt
    const inherited = manifests.find(isSame)
    const advised = advice.findLast(isSame)
    return {
      ...(inherited ? { handoff: inherited.manifest } : {}),
      ...(advised ? { referee: advised.record } : {})
    }
  }
}
