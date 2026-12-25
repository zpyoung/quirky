import type { HandoffAllowance } from '../../packages/plugin-sdk/handoff'
import type { StoredLoop } from './loop-database'
import { MS_PER_MINUTE } from './loop-iteration-evidence'

/**
 * The loop's caps and what it has used of them, over all its sessions. `admitted` is an iteration
 * that may already run, however far the cap was lowered since it began.
 */
export function loopAllowance(loop: StoredLoop, admitted = 0): HandoffAllowance {
  const { caps } = loop.config
  return {
    attempts: {
      limit: caps.maxIterations === undefined ? null : Math.max(caps.maxIterations, admitted),
      spent: loop.iterationsCompleted
    },
    activeMs: {
      limit: caps.maxActiveMinutes === undefined ? null : caps.maxActiveMinutes * MS_PER_MINUTE,
      spent: loop.activeMs
    },
    costUsd: {
      limit: caps.maxCostUsd ?? null,
      spent: loop.costUsd ?? (loop.iterationsCompleted === 0 ? 0 : null)
    }
  }
}
