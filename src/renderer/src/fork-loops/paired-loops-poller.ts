import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { onRuntimeEnvironmentsRetired } from '@/runtime/runtime-environment-revision'
import { LOOPS_CHANNELS } from '../../../shared/fork-loops/api'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import {
  forgetPairedLoops,
  markPairedLoopsUnconfirmed,
  readPairedLoops,
  recordPairedLoopList,
  recordPairedLoopReadFailure
} from './paired-loops-store'

export const PAIRED_LOOPS_INTERVAL_MS = 5000

type Poll = {
  watchers: number
  request: AbortController | null
  timer: ReturnType<typeof setTimeout> | undefined
}

const polls = new Map<string, Poll>()

function suspend(poll: Poll): void {
  clearTimeout(poll.timer)
  poll.request?.abort()
}

/** Replaces any read in flight, so an older answer cannot overwrite what is known since. */
function read(environmentId: string, poll: Poll): void {
  suspend(poll)
  const request = new AbortController()
  poll.request = request
  const settle = (apply: () => void): void => {
    if (request.signal.aborted) {
      return
    }
    apply()
    poll.timer = setTimeout(() => read(environmentId, poll), PAIRED_LOOPS_INTERVAL_MS)
  }
  callRuntimeRpc<LoopSnapshot[]>(
    { kind: 'environment', environmentId },
    LOOPS_CHANNELS.list,
    {},
    {
      signal: request.signal,
      timeoutMs: PAIRED_LOOPS_INTERVAL_MS,
      reuseRecentCompatibilityFailure: true
    }
  ).then(
    (loops) => settle(() => recordPairedLoopList(environmentId, loops)),
    () => settle(() => recordPairedLoopReadFailure(environmentId))
  )
}

/** Keeps one host's loops current until released; any number of watchers share one read. */
export function watchPairedLoops(environmentId: string): () => void {
  const existing = polls.get(environmentId)
  const poll: Poll = existing ?? { watchers: 0, request: null, timer: undefined }
  poll.watchers += 1
  if (!existing) {
    polls.set(environmentId, poll)
    const receivedAt = readPairedLoops(environmentId)?.receivedAt ?? 0
    if (Date.now() - receivedAt > PAIRED_LOOPS_INTERVAL_MS) {
      markPairedLoopsUnconfirmed(environmentId)
    }
    read(environmentId, poll)
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    poll.watchers -= 1
    if (poll.watchers === 0) {
      suspend(poll)
      polls.delete(environmentId)
    }
  }
}

/** Re-reads a watched host now instead of at the next interval. */
export function refreshPairedLoops(environmentId: string): void {
  const poll = polls.get(environmentId)
  if (poll) {
    read(environmentId, poll)
  }
}

// a re-paired id can name another machine, whose loops must not inherit the old list
onRuntimeEnvironmentsRetired((environmentIds) => {
  for (const environmentId of environmentIds) {
    const poll = polls.get(environmentId)
    if (poll) {
      suspend(poll)
      poll.timer = setTimeout(() => read(environmentId, poll), 0)
    }
    forgetPairedLoops(environmentId)
  }
})
