import {
  redactObjectiveExplanation,
  shownAgentQuestion,
  shownPauseDetail,
  type AdaptiveIterationDetail
} from '../../shared/fork-loops/adaptive-iteration-detail'
import type { IterationDetail } from '../../shared/fork-loops/api'
import type { LoopAgentsSummary } from '../../shared/fork-loops/loop-agent-report'
import { MAIN_MEMBER_ID } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopResultQuestion } from '../../shared/fork-loops/loop-checkpoint'
import type { LoopBudgetSummary } from '../../shared/fork-loops/loop-budget-report'
import type { LoopOwnerDecisionsView } from '../../shared/fork-loops/loop-owner-decision'
import type { LoopRaceSummary } from '../../shared/fork-loops/loop-race'
import { LOOP_RECENT_ITERATIONS_LIMIT, type LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { sessionBindingOf } from './loop-agent-sessions'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopDriver } from './loop-driver'
import { loopRecoveryStateOf } from './loop-recovery-state'
import type { LoopStore } from './loop-store'
import type { UnconfirmedAgent } from './loop-unconfirmed-agents'

/** Only its model and effort, because its other arguments can hold anything a person typed. */
function ownAgentOf(loop: StoredLoop): LoopSnapshot['ownAgent'] {
  const { model, effort } = sessionBindingOf(loop, MAIN_MEMBER_ID, null)
  return loop.config.adaptive && (model !== null || effort !== null)
    ? { ...(model === null ? {} : { model }), ...(effort === null ? {} : { effort }) }
    : undefined
}

/** What clients see of a loop: its stored row plus what its driver is doing right now. */
export function loopSnapshotOf(args: {
  loop: StoredLoop
  store: Pick<LoopStore, 'listIterations' | 'listDecisions' | 'listQueue'>
  driver: Pick<LoopDriver, 'current' | 'unverifiableSince'> | undefined
  warnings: string[] | undefined
  ownerDecisions?: LoopOwnerDecisionsView
  budget?: LoopBudgetSummary
  resultQuestion?: LoopResultQuestion | undefined
  agents?: LoopAgentsSummary | undefined
  race?: LoopRaceSummary | undefined
  unconfirmedAgents?: ((loopId: string) => UnconfirmedAgent[] | null) | undefined
  now?: number
}): LoopSnapshot {
  const { loop, store, driver, warnings, ownerDecisions, budget, resultQuestion, agents, race } =
    args
  const iterations = store.listIterations(loop.id, { limit: LOOP_RECENT_ITERATIONS_LIMIT })
  const marker =
    loop.state === 'paused' &&
    (loop.pauseReason === 'agent-blocked' || loop.pauseReason === 'agent-decide')
      ? iterations.at(-1)?.markers.find((m) => m.kind === 'blocked' || m.kind === 'decide')
      : undefined
  const current = driver?.current()
  const unverifiableSince = driver?.unverifiableSince() ?? null
  // once nothing is left to answer, clients must stop asking what that usage cost
  const isAnswered = loop.pauseDetail === 'usage-unmeasured' && budget?.unmeasured.length === 0
  const pauseDetail = isAnswered ? undefined : shownPauseDetail(loop)
  const ownAgent = ownAgentOf(loop)
  const decision = loop.objective ? store.listDecisions(loop.id, 1).at(-1) : undefined
  const snapshot: LoopSnapshot = {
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
    ...(budget ? { budget } : {}),
    ...(resultQuestion ? { resultQuestion } : {}),
    ...(agents ? { agents } : {}),
    ...(ownAgent ? { ownAgent } : {}),
    ...(race ? { race } : {})
  }
  return loop.config.adaptive
    ? {
        ...snapshot,
        recovery: loopRecoveryStateOf({
          loop,
          snapshot,
          iterations,
          unconfirmedAgents: args.unconfirmedAgents?.(loop.id),
          now: args.now ?? Date.now()
        })
      }
    : snapshot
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
