import { LOOP_RECENT_ITERATIONS_LIMIT, type LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { StoredLoop } from './loop-database'
import type { LoopDriver } from './loop-driver'
import type { LoopStore } from './loop-store'

/** What clients see of a loop: its stored row plus what its driver is doing right now. */
export function loopSnapshotOf(args: {
  loop: StoredLoop
  store: Pick<LoopStore, 'listIterations' | 'listDecisions' | 'listQueue'>
  driver: Pick<LoopDriver, 'current' | 'unverifiableSince'> | undefined
  warnings: string[] | undefined
}): LoopSnapshot {
  const { loop, store, driver, warnings } = args
  const iterations = store.listIterations(loop.id, { limit: LOOP_RECENT_ITERATIONS_LIMIT })
  const marker =
    loop.state === 'paused' &&
    (loop.pauseReason === 'agent-blocked' || loop.pauseReason === 'agent-decide')
      ? iterations.at(-1)?.markers.find((m) => m.kind === 'blocked' || m.kind === 'decide')
      : undefined
  const current = driver?.current()
  const unverifiableSince = driver?.unverifiableSince() ?? null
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
    ...(loop.pauseDetail ? { pauseDetail: loop.pauseDetail } : {}),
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
      ? { pendingQuestion: { kind: marker.kind, text: marker.text ?? '' } }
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
              ? { decision: { at: decision.at, explanation: decision.explanation } }
              : {})
          }
        }
      : {})
  }
}
