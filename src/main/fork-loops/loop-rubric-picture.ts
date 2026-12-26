import { crc32 } from 'node:zlib'
import { readRasterImageDimensions } from '../../shared/raster-image-dimensions'
import { detectImageFileSignature } from '../image-file-signature'

/** A picture as Claude's API takes it. It lives only in memory and is never stored. */
export type RubricPicture = {
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  /** Base64. */
  data: string
}

/** As base64 this stays under the 5 MB that the strictest provider takes. */
export const RUBRIC_PICTURE_MAX_BYTES = 3 * 1024 * 1024
/** All pictures of one version together; a comparison sends two versions. */
export const RUBRIC_PICTURES_MAX_BYTES = 6 * 1024 * 1024
const PICTURE_MAX_SIDE_PIXELS = 8_000

const PNG_SIGNATURE_BYTES = 8
const JPEG_SCAN = Buffer.from('ffda', 'hex')
const JPEG_END = Buffer.from('ffd9', 'hex')

/** Every chunk up to the end is there, with the checksum it was written with. */
function isWholePng(bytes: Buffer): boolean {
  let at = PNG_SIGNATURE_BYTES
  while (at + 12 <= bytes.length) {
    const checksumAt = at + 8 + bytes.readUInt32BE(at)
    if (
      checksumAt + 4 > bytes.length ||
      crc32(bytes.subarray(at + 4, checksumAt)) !== bytes.readUInt32BE(checksumAt)
    ) {
      return false
    }
    if (bytes.toString('latin1', at + 4, at + 8) === 'IEND') {
      return true
    }
    at = checksumAt + 4
  }
  return false
}

/** A client may leave out a picture it can't decode, so one cut off while it was written isn't sent. */
function isWhole(bytes: Buffer, mediaType: RubricPicture['mediaType']): boolean {
  switch (mediaType) {
    case 'image/png':
      return isWholePng(bytes)
    case 'image/jpeg':
      return bytes.lastIndexOf(JPEG_END) > bytes.lastIndexOf(JPEG_SCAN)
    case 'image/webp':
      return bytes.length >= 8 + bytes.readUInt32LE(4)
  }
}

/** Decides by the bytes, never by the file's name. A GIF is refused: only one frame would be seen. */
export function rubricPictureOf(
  bytes: Buffer
): { picture: RubricPicture } | { unavailable: string } {
  const mediaType = detectImageFileSignature(bytes)?.mimeType
  const size = readRasterImageDimensions(bytes)
  if (mediaType === undefined || mediaType === 'image/gif' || !size) {
    return { unavailable: 'not_a_picture' }
  }
  if (Math.max(size.width, size.height) > PICTURE_MAX_SIDE_PIXELS) {
    return { unavailable: 'too_large' }
  }
  return isWhole(bytes, mediaType)
    ? { picture: { mediaType, data: bytes.toString('base64') } }
    : { unavailable: 'unreadable' }
}
