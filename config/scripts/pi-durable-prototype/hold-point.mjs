import { writeSync } from 'node:fs'

/**
 * Freezes this process at a named point, so the supervisor's SIGKILL lands exactly there.
 * Blocking the whole thread matters: awaiting would let a pending commit slip through first.
 */
export function createHoldPoints(world, wanted) {
  let remaining = wanted?.occurrence ?? 1
  return (point) => {
    if (point !== wanted?.point || --remaining > 0) {
      return
    }
    world.log('held', { point })
    writeSync(1, `${JSON.stringify({ event: 'held', point })}\n`)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  }
}
