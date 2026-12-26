import { AGENT_DID_NOT_STOP } from '../../shared/fork-loops/loop-agent-change-detail'
import { CRITIC_ROUNDS_USED, CRITIC_UNAVAILABLE } from '../../shared/fork-loops/loop-critic-hold'
import type { LoopAgentChangeStore } from './loop-agent-change-store'
import type { LoopAgentPane } from './loop-adaptive-columns'
import { isLoopsOwnAgent, type LoopCaller } from './loop-caller'
import type { LoopCriticStore } from './loop-critic-store'
import type { StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'
import type { LoopStore } from './loop-store'

/**
 * What someone settles by resuming a loop, besides starting it. The loop's own agents may resume some
 * pauses, but that gives them no new review rounds and confirms nothing. Call it before the resume
 * clears why the loop is paused, in the same transaction.
 */
export function settleByResuming(
  {
    loop,
    caller,
    raceWorkers,
    runtime
  }: {
    loop: StoredLoop
    /** Absent for the host's own calls, which settle nothing either. */
    caller: LoopCaller | undefined
    /** The panes of this loop's race workers. */
    raceWorkers?: readonly LoopAgentPane[]
    runtime: Pick<LoopDriverRuntime, 'getTerminalPtyIdForHandle' | 'getTerminalHandleForPaneKey'>
  },
  stores: {
    loops: Pick<LoopStore, 'updateLoop'>
    agents: Pick<LoopAgentChangeStore, 'clearFailedStarts' | 'confirmStopped'>
    reviews: Pick<LoopCriticStore, 'reviews'>
  }
): void {
  // a change can still be open after the agent plan was removed
  if (!caller || isLoopsOwnAgent(caller, loop, runtime, raceWorkers)) {
    return
  }
  stores.agents.clearFailedStarts(loop.id)
  // the avatar acts under a rule, which says nothing about this pause
  if (caller.kind === 'avatar') {
    return
  }
  if (loop.pauseDetail === AGENT_DID_NOT_STOP) {
    stores.agents.confirmStopped(loop.id)
  }
  if (loop.pauseDetail === CRITIC_ROUNDS_USED || loop.pauseDetail === CRITIC_UNAVAILABLE) {
    stores.loops.updateLoop(loop.id, {
      criticReviewedThrough: stores.reviews.reviews(loop.id).at(-1)?.review ?? 0
    })
  }
}
