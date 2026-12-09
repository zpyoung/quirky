/**
 * Decodes file or stdin bytes: UTF-8, or UTF-16 when a byte-order mark says so, with the mark
 * stripped. Undefined for UTF-32, which TextDecoder cannot read and whose FF FE 00 00 signature
 * would otherwise pass as UTF-16LE.
 */
export function decodeTextWithByteOrderMark(bytes: Uint8Array): string | undefined {
  const utf32 =
    bytes.length >= 4 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0) ||
      (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff))
  if (utf32) {
    return undefined
  }
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'
  return new TextDecoder(encoding).decode(bytes)
}
