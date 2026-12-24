import { OutputBuffer } from '@earendil-works/chord/output'
import { TAIL_LIMITS, type OutputTail } from './output-tail.ts'

export function chordOutputTail(): OutputTail {
  const output = new OutputBuffer({ ...TAIL_LIMITS, retain: 'tail' })
  return {
    push(chunk) {
      output.push(chunk)
    },
    snapshot: () => output.snapshot()
  }
}
