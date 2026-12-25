import { createStore } from 'zustand/vanilla'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'

/** The last loop list one paired host sent. */
export type PairedLoopRead = {
  /** Null when the host never answered with a list. */
  loops: readonly LoopSnapshot[] | null
  receivedAt: number | null
  /** False once a later read failed or contact was lost: `loops` may be out of date. */
  confirmed: boolean
}

// kept out of `loopsById` because a host paired to itself reports the same loop ids twice
export const pairedLoopsStore = createStore<{ reads: ReadonlyMap<string, PairedLoopRead> }>(() => ({
  reads: new Map()
}))

function writeRead(environmentId: string, read: PairedLoopRead): void {
  pairedLoopsStore.setState(({ reads }) => ({ reads: new Map(reads).set(environmentId, read) }))
}

export function readPairedLoops(environmentId: string): PairedLoopRead | undefined {
  return pairedLoopsStore.getState().reads.get(environmentId)
}

export function recordPairedLoopList(environmentId: string, loops: readonly LoopSnapshot[]): void {
  writeRead(environmentId, { loops, receivedAt: Date.now(), confirmed: true })
}

/** Applies one action result; without a list yet, the next read supplies the loop. */
export function recordPairedLoop(environmentId: string, loop: LoopSnapshot): void {
  const read = readPairedLoops(environmentId)
  if (!read?.loops) {
    return
  }
  const known = read.loops.some(({ id }) => id === loop.id)
  writeRead(environmentId, {
    ...read,
    loops: known
      ? read.loops.map((current) => (current.id === loop.id ? loop : current))
      : [...read.loops, loop]
  })
}

export function recordPairedLoopReadFailure(environmentId: string): void {
  writeRead(environmentId, {
    loops: null,
    receivedAt: null,
    ...readPairedLoops(environmentId),
    confirmed: false
  })
}

export function markPairedLoopsUnconfirmed(environmentId: string): void {
  if (readPairedLoops(environmentId)?.confirmed) {
    recordPairedLoopReadFailure(environmentId)
  }
}

export function forgetPairedLoops(environmentId: string): void {
  if (readPairedLoops(environmentId)) {
    pairedLoopsStore.setState(({ reads }) => ({
      reads: new Map([...reads].filter(([id]) => id !== environmentId))
    }))
  }
}
