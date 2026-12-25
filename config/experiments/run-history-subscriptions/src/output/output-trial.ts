import { isDeepStrictEqual } from 'node:util'
import { getHeapStatistics } from 'node:v8'
import type { Check } from '../checks/replay-checks.ts'
import { WORKLOAD_SEED } from '../workload/run-history-workload.ts'
import { seededRandom } from '../workload/seeded-random.ts'
import { TAIL_LIMITS, type CreateOutputTail, type TailSnapshot } from './output-tail.ts'

const LINES = 24_000
const CHUNK_LENGTH = 4096
const PASSES = 8
/** A snapshot per this many chunks stands for a progress update. */
const SNAPSHOT_CHUNKS = 32

export type OutputMeasurement = {
  cpuMs: number
  peakHeapBytes: number
  retainedHeapBytes: number
  streamedBytes: number
  snapshots: number
}

/** Short lines, where the line limit decides, then long ones, where the byte limit does. */
export function gateOutputChunks(): string[] {
  const random = seededRandom(WORKLOAD_SEED)
  const lines = Array.from({ length: LINES }, (_, index) => {
    const words = (index < LINES / 2 ? 2 : 20) + Math.floor(random() * 12)
    const body = Array.from({ length: words }, () => `case-${Math.floor(random() * 9000)}`)
    return `\u001b[32m✓\u001b[39m ${body.join(' ')}\n`
  })
  const text = lines.join('')
  return Array.from({ length: Math.ceil(text.length / CHUNK_LENGTH) }, (_, index) =>
    text.slice(index * CHUNK_LENGTH, (index + 1) * CHUNK_LENGTH)
  )
}

function streamOutput(
  chunks: string[],
  createTail: CreateOutputTail,
  onSnapshot: (snapshot: TailSnapshot) => void
) {
  const tail = createTail()
  let pushed = 0
  for (let pass = 0; pass < PASSES; pass += 1) {
    for (const chunk of chunks) {
      tail.push(chunk)
      pushed += 1
      if (pushed % SNAPSHOT_CHUNKS === 0) {
        onSnapshot(tail.snapshot())
      }
    }
  }
  onSnapshot(tail.snapshot())
  return tail
}

/** Works the answer out from the whole stream, which neither arm may keep. */
function expectedTail(chunks: string[]): TailSnapshot {
  const text = chunks.join('')
  const lines = text.split(/(?<=\n)/)
  const kept = lines.slice(-TAIL_LIMITS.maxLines)
  while (Buffer.byteLength(kept.join('')) > TAIL_LIMITS.maxBytes) {
    kept.shift()
  }
  const keptText = kept.join('')
  return {
    text: keptText.replaceAll('\u001b[32m', '').replaceAll('\u001b[39m', ''),
    droppedBytes: Buffer.byteLength(text) * PASSES - Buffer.byteLength(keptText),
    droppedLines: lines.length * PASSES - kept.length
  }
}

export function checkOutputTails(arms: Record<string, CreateOutputTail>): Check[] {
  const chunks = gateOutputChunks()
  const expected = expectedTail(chunks)
  const byArm = Object.entries(arms).map(([arm, createTail]) => {
    const snapshots: TailSnapshot[] = []
    streamOutput(chunks, createTail, (snapshot) => snapshots.push(snapshot))
    return { arm, snapshots }
  })
  return [
    ...byArm.map(({ arm, snapshots }) => ({
      name: `${arm} keeps the expected tail`,
      passed: isDeepStrictEqual(snapshots.at(-1), expected),
      detail: ''
    })),
    {
      name: 'both output arms agree on every snapshot',
      passed: byArm.every(({ snapshots }) => isDeepStrictEqual(snapshots, byArm[0].snapshots)),
      detail: `${byArm[0].snapshots.length} snapshots`
    }
  ]
}

export function measureOutputTail(createTail: CreateOutputTail): OutputMeasurement {
  const { gc } = globalThis
  if (!gc) {
    throw new Error('Run trials with --expose-gc')
  }
  const usedHeap = () => getHeapStatistics().used_heap_size
  const chunks = gateOutputChunks()
  streamOutput(chunks, createTail, () => {})
  gc()
  const baseHeap = usedHeap()
  let peakHeap = baseHeap
  let snapshots = 0
  const cpuStart = process.cpuUsage()
  const tail = streamOutput(chunks, createTail, () => {
    snapshots += 1
    peakHeap = Math.max(peakHeap, usedHeap())
  })
  const { user, system } = process.cpuUsage(cpuStart)
  gc()
  const retainedHeapBytes = usedHeap() - baseHeap
  // Read after the collection, so the tail is still held while the heap is measured.
  tail.snapshot()
  return {
    cpuMs: (user + system) / 1000,
    peakHeapBytes: peakHeap - baseHeap,
    retainedHeapBytes,
    streamedBytes: chunks.reduce((total, chunk) => total + Buffer.byteLength(chunk), 0) * PASSES,
    snapshots
  }
}
