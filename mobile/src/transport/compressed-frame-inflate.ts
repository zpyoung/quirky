import { gunzipSync } from 'fflate'
import {
  inflateCompressedFrame,
  type CompressedFrameCodec,
  type InflatedFrame
} from '../../../src/shared/paired-e2ee-compressed-frame'

const FFLATE_CODEC: CompressedFrameCodec = {
  gunzip: (gzipped, outputLimit) => gunzipSync(gzipped, { out: new Uint8Array(outputLimit) }),
  decodeUtf8: (bytes) => new TextDecoder().decode(bytes)
}

/** What a compressed frame carries, or null for any other binary frame; throws on a corrupt one. */
export function inflateMobileCompressedFrame(frame: Uint8Array): InflatedFrame | null {
  return inflateCompressedFrame(frame, FFLATE_CODEC)
}
