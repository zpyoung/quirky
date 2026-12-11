import { GrowingByteBuffer } from './growing-byte-buffer'

type OutputSink = {
  write: (chunk: Buffer | string) => void
  buffer: () => Buffer
  text: () => string
  truncated: () => boolean
}

export function createOutputSink(
  maxBytes: number,
  outputCapture: 'head' | 'tail' = 'head'
): OutputSink {
  const tail = outputCapture === 'tail' ? new GrowingByteBuffer() : null
  const head: Buffer[] = []
  let received = 0

  function buffer(): Buffer {
    if (tail) {
      return tail.toBuffer()
    }
    return head.length === 1 ? head[0] : Buffer.concat(head)
  }

  return {
    write(value) {
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value)
      const room = maxBytes - received
      received += bytes.length
      if (tail) {
        tail.appendRetainedSuffix(bytes, maxBytes)
        return
      }
      if (room <= 0) {
        return
      }
      head.push(bytes.length > room ? bytes.subarray(0, room) : bytes)
    },
    buffer,
    text: () => (tail ? tail.toString() : buffer().toString()),
    truncated: () => received > maxBytes
  }
}
