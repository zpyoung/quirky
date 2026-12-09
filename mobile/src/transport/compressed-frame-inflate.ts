import { gunzipSync } from 'fflate'
import { readCompressedFrame } from '../../../src/shared/paired-e2ee-compressed-frame'
import {
  REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES,
  REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES
} from '../../../src/shared/remote-runtime-memory-limits'

type InflatedFrame = { kind: 'text'; text: string } | { kind: 'binary'; bytes: Uint8Array }

export function inflateCompressedFrame(frame: Uint8Array): InflatedFrame | null {
  const compressed = readCompressedFrame(frame)
  if (!compressed) {
    return null
  }
  const { payloadKind, inflatedByteLength, gzipped } = compressed
  const limit =
    payloadKind === 'text'
      ? REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES
      : REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES
  if (inflatedByteLength > limit) {
    throw new Error('Compressed frame exceeds the outbound limit')
  }
  // One extra byte makes oversized output fail the exact length check.
  const bytes = gunzipSync(gzipped, { out: new Uint8Array(inflatedByteLength + 1) })
  if (bytes.byteLength !== inflatedByteLength) {
    throw new Error('Compressed frame inflated to an unexpected length')
  }
  return payloadKind === 'binary'
    ? { kind: 'binary', bytes }
    : { kind: 'text', text: new TextDecoder().decode(bytes) }
}
