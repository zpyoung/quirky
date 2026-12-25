import type { LoopBudgetGate } from '../../shared/fork-loops/loop-budget-gate'
import type { DecideNextInput } from '../../shared/fork-loops/loop-decision'
import type {
  HoldSignals,
  IterationEvidence,
  IterationRecord,
  LoopConfig
} from '../../shared/fork-loops/loop-types'
import { loopConnection } from './loop-agent-session'
import type { StoredLoop } from './loop-database'
import type { LoopDriverDeps } from './loop-driver-types'
import { buildRuntimeState, toRecord } from './loop-iteration-evidence'
import { isUserTyping } from './loop-pane-activity'
import type { LoopPromptHold } from './loop-prompt-hold'
import type { LoopStore } from './loop-store'

/** Every ended attempt of the loop, oldest first. */
export function readHistory(
  deps: { store: Pick<LoopStore, 'listIterations'> },
  loopId: string
): IterationRecord[] {
  return deps.store
    .listIterations(loopId)
    .map(toRecord)
    .filter((record): record is IterationRecord => record !== null)
}

/** Everything a decision reads that both Standard and adaptive loops share. */
export function readDecisionInput(args: {
  deps: LoopDriverDeps
  loop: StoredLoop
  promptHold: Pick<LoopPromptHold, 'read'>
  latest: IterationEvidence | null
  latestDone: LoopConfig['done'] | null
  requested: Pick<HoldSignals, 'userPaused' | 'stopRequested'>
  now: number
  budget?: LoopBudgetGate
}): DecideNextInput {
  const { deps, loop, latest, latestDone } = args
  const history = readHistory(deps, loop.id)
  const last = history.at(-1) ?? null
  return {
    loop: loop.config,
    state: buildRuntimeState(loop, last, history),
    history,
    latest,
    ...(latest && latestDone ? { latestDone } : {}),
    now: args.now,
    ...(args.budget ? { budget: args.budget } : {}),
    hold: {
      ...args.requested,
      awaitingApproval:
        args.promptHold.read(deps, loop.paneKey) !== 'idle' ||
        deps.nestedWork?.mustWaitFor(loop) === true,
      connection: last ? loopConnection(deps.runtime, loop) : 'live',
      userTyping: isUserTyping(deps, loop.paneKey)
    },
    ...(loop.config.promptSource.kind === 'queue' ? { queue: deps.store.listQueue(loop.id) } : {})
  }
}
