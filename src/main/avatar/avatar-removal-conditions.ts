import { z } from 'zod'
import type { AvatarRuleCondition } from '../../shared/avatar/avatar-floor-lifting'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import type { AvatarRpcPort } from './avatar-rpc-port'

/** Which removal conditions hold right now. A condition that couldn't be read is absent, and absent fails closed. */
export type RemovalConditionFacts = Partial<Record<AvatarRuleCondition, boolean>>

const WORKTREE_PS = z.looseObject({
  worktrees: z.array(
    z.looseObject({
      worktreeId: z.string(),
      linkedPR: z.looseObject({ state: z.string() }).nullish()
    })
  )
})
const AUTOMATION_SHOW = z.looseObject({
  automation: z.looseObject({
    enabled: z.boolean(),
    lastRunAt: z.number().optional(),
    nextRunAt: z.number().nullish()
  })
})
const HEIMDALL_DETAIL = z.looseObject({
  watcher: z.looseObject({
    entry: z.looseObject({ enrollment: z.looseObject({ enabled: z.boolean().optional() }) })
  }),
  ledger: z.looseObject({ entries: z.array(z.looseObject({ kind: z.string() })).optional() })
})
const WORKER_LIST = z.looseObject({
  workers: z.array(
    z.looseObject({
      dispatchId: z.string(),
      workerState: z.string().optional(),
      terminalState: z.string().nullish()
    })
  )
})

const SETTLED_WORKER_STATES: readonly string[] = ['succeeded', 'failed', 'stopped', 'abandoned']
const STOPPED_TERMINAL_STATES: readonly string[] = ['reclaimable', 'released']

async function attempt(read: () => Promise<RemovalConditionFacts>): Promise<RemovalConditionFacts> {
  try {
    return await read()
  } catch {
    return {}
  }
}

/**
 * Reads the state a removal rule's condition is about, fresh from the owner host: a worktree's PR
 * merge state, an automation's schedule, a watcher's arming and ledger, a worker's liveness.
 */
export function readRemovalConditions(
  rpc: AvatarRpcPort,
  hostId: string,
  verb: string,
  params: unknown,
  target: { id: string; worktreeId: string | null }
): Promise<RemovalConditionFacts> {
  switch (verb) {
    case 'worktree.rm':
      return attempt(async () => {
        const ps = WORKTREE_PS.parse(await rpc.call(hostId, 'worktree.ps', {}))
        const row = ps.worktrees.find((candidate) => candidate.worktreeId === target.worktreeId)
        return { merged: row?.linkedPR?.state.toLowerCase() === 'merged' }
      })
    case 'automation.remove':
      return attempt(async () => {
        const { automation } = AUTOMATION_SHOW.parse(
          await rpc.call(hostId, 'automation.show', { id: target.id })
        )
        return {
          disabled: !automation.enabled,
          finished: automation.lastRunAt !== undefined && !automation.enabled
        }
      })
    case 'heimdall.remove':
    case 'heimdall:command':
      return attempt(async () => {
        const detail = HEIMDALL_DETAIL.parse(
          await rpc.call(hostId, 'heimdall:detail', localWatcherTarget(target.id))
        )
        return {
          disarmed: detail.watcher.entry.enrollment.enabled === false,
          finished: (detail.ledger.entries ?? []).some((entry) => entry.kind === 'terminal')
        }
      })
    case 'orchestration.abandon': {
      const dispatch = z.looseObject({ dispatch: z.string() }).safeParse(params)
      if (!dispatch.success) {
        return Promise.resolve({})
      }
      return attempt(async () => {
        const list = WORKER_LIST.parse(await rpc.call(hostId, 'orchestration.workerList', {}))
        const worker = list.workers.find(
          (candidate) => candidate.dispatchId === dispatch.data.dispatch
        )
        const settled =
          worker?.workerState !== undefined && SETTLED_WORKER_STATES.includes(worker.workerState)
        const released =
          typeof worker?.terminalState === 'string' &&
          STOPPED_TERMINAL_STATES.includes(worker.terminalState)
        return { stopped: settled || released }
      })
    }
    default:
      return Promise.resolve({})
  }
}
