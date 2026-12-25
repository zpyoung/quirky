import { structuralValuesEqual } from '../structural-value-equality'
import { decideAdaptive } from './adaptive-decision'
import {
  capPause,
  dispatchAction,
  interruptionAction,
  pause,
  requestPause,
  resolveNextPrompt,
  usageLimitAction,
  type DecideNextInput,
  type LoopAction
} from './loop-decision-rules'
import { isNoProgress } from './loop-progress'
import type { IterationEvidence, LoopConfig } from './loop-types'

export type { DecideNextInput, LoopAction, LoopQueueItemView } from './loop-decision-rules'

export function hasDoneSignal(done: LoopConfig['done']): boolean {
  return done.check !== undefined || done.evaluator !== undefined
}

/** A `LOOP_DONE` marker only arms an `on-claim` check; it never counts as a signal by itself. */
function doneSignalsPassed(done: LoopConfig['done'], latest: IterationEvidence): boolean {
  if (!hasDoneSignal(done)) {
    return false
  }
  if (done.check) {
    const claimed = latest.markers.some((marker) => marker.kind === 'done')
    if (done.check.runWhen === 'on-claim' && !claimed) {
      return false
    }
    if (!latest.check?.ran || !latest.check.pass) {
      return false
    }
  }
  if (done.evaluator && latest.evaluator?.verdict !== 'met') {
    return false
  }
  return true
}

function evidencePause(input: DecideNextInput, latest: IterationEvidence): LoopAction | null {
  const { loop, history, now } = input
  const paused = requestPause(latest) ?? capPause(input, latest)
  if (paused) {
    return paused
  }
  return loop.noProgress && isNoProgress(history, latest)
    ? pause('no-progress')
    : usageLimitAction(loop, latest, now)
}

/**
 * Chooses what the loop does after an iteration (or at start when `latest` is null). Pure and
 * total: the same input always yields the same action and nothing here reads a clock or does IO.
 * Rules are checked in precedence order: stop/pause holds, connection, crash handling, completion,
 * protected paths, markers, caps, no-progress, usage limit, queue, ask-before-next, then pacing and
 * holds before the next iteration starts. An adaptive loop is decided by `decideAdaptive` instead.
 */
export function decideNext(input: DecideNextInput): LoopAction {
  const { loop, latest } = input
  if (loop.adaptive) {
    return decideAdaptive(input, loop.adaptive).action
  }
  const interrupted = interruptionAction(input)
  if (interrupted) {
    return interrupted
  }

  if (latest) {
    const evidenceMatchesDone =
      input.latestDone === undefined || structuralValuesEqual(input.latestDone, loop.done)
    if (evidenceMatchesDone && doneSignalsPassed(loop.done, latest)) {
      return { kind: 'complete' }
    }
    const paused = evidencePause(input, latest)
    if (paused) {
      return paused
    }
  } else {
    const capped = capPause(input, null)
    if (capped) {
      return capped
    }
  }

  const next = resolveNextPrompt(input)
  if ('exhausted' in next) {
    return hasDoneSignal(loop.done) ? pause('queue-exhausted') : { kind: 'complete' }
  }
  return dispatchAction(input, next.promptSource)
}
