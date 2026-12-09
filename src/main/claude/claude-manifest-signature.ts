// Verifies the detached OpenPGP signature Anthropic publishes beside each Claude Code release manifest.

import { createPublicKey, verify } from 'node:crypto'

// Fingerprint 31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE, from https://downloads.claude.ai/keys/claude-code.asc.
const SIGNING_KEY = createPublicKey({
  format: 'jwk',
  key: {
    kty: 'RSA',
    n: 'p28rSV5I8HmK8CK9GixBUZR_gtJxeOCsRXO4EJiej40jzBmQA3cWXGosVO82ZfFsRKVTtMC5iB_HH9sxjncrmYNWGroJNbx29m_FgYQBgkCXT4AfFl6rnnXqRGLZOerj_4AqE4yQ1GZbhBgR55Z7ro0ieKK8RHYUspBKAFHyWRhCCz6THW6YRbf0p_hG_08TOY6Sj3cJ7_AEoTRf9ZmVNX1k0KvbUSiVGpGY9OIHWgxRJUF2pArU4o_hk-sqGAgEUh8Bjvjwvz6-quLXPg-y0Y8Ugb1Fg6BUppam_zydYY_Q_-yNjnuF154gD1jEeeir8R5czs6zUHSbo2yXUpAsIdWYo5End8vGsluVmFExnUWm_fTVMGoM5Wm3v1VRepMydEnJ-atz4oQdmPQcKNAip5GJO2uyk--xFr9CpKvlR5jral92toYV_m-mur3va8ydamWBo_qG7_wt0sdS81IwH6lcu0SQ39rgKD-bdoPLv05EqVMYTFRI2QZEsWGYTMs0DOrfCIJFH50qyD0x4sWw1gEWeG3jDgY8cj2StZz-zjqzUd05CibcCzEAGm1EQg5y9D40tIsAU1OI7bpgQ9V0lC8lrqE7zJY66UK9Z1daA8jrdDi6migNjHFrXfT3V4QvMthCIO05q05SS3x2G3ZpIgmI-CePUPB1pDf-lhPkU1M',
    e: 'AQAB'
  }
})
const MODULUS_BYTES = 512
const HASH_BY_OPENPGP_ID: Record<number, string> = { 8: 'sha256', 9: 'sha384', 10: 'sha512' }

type SignaturePacket = { signedHeader: Buffer; hash: string; signature: Buffer }

function unarmor(armored: string): Buffer {
  const lines = armored.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === '')
  const end = lines.findIndex((line) => line.startsWith('=') || line.startsWith('-----END'))
  return Buffer.from(lines.slice(start + 1, end).join(''), 'base64')
}

function parseSignaturePacket(bytes: Buffer): SignaturePacket {
  const tag = bytes[0] ?? 0
  let offset = 2
  let length = bytes[1] ?? 0
  if (tag & 0x40) {
    if (length >= 192) {
      throw new Error('unsupported signature packet length')
    }
  } else if ((tag & 3) === 1) {
    length = bytes.readUInt16BE(1)
    offset = 3
  } else if ((tag & 3) === 2) {
    length = bytes.readUInt32BE(1)
    offset = 5
  }
  const packetTag = tag & 0x40 ? tag & 0x3f : (tag >> 2) & 0xf
  const body = bytes.subarray(offset, offset + length)
  const [version, type, algorithm, hashId] = body
  const hash = hashId === undefined ? undefined : HASH_BY_OPENPGP_ID[hashId]
  if (packetTag !== 2 || version !== 4 || type !== 0 || algorithm !== 1 || !hash) {
    throw new Error('unsupported signature')
  }
  const hashedEnd = 6 + body.readUInt16BE(4)
  const unhashedEnd = hashedEnd + 2 + body.readUInt16BE(hashedEnd)
  const mpiStart = unhashedEnd + 2
  const mpiBytes = Math.ceil(body.readUInt16BE(mpiStart) / 8)
  const raw = body.subarray(mpiStart + 2, mpiStart + 2 + mpiBytes)
  const signature = Buffer.concat([Buffer.alloc(MODULUS_BYTES - raw.length), raw])
  return { signedHeader: body.subarray(0, hashedEnd), hash, signature }
}

/** True only when `armoredSignature` is a valid signature of exactly `manifest` by Anthropic's release key. */
export function isClaudeManifestSignatureValid(
  manifest: Buffer,
  armoredSignature: string
): boolean {
  try {
    const { signedHeader, hash, signature } = parseSignaturePacket(unarmor(armoredSignature))
    const trailer = Buffer.alloc(6)
    trailer[0] = 4
    trailer[1] = 0xff
    trailer.writeUInt32BE(signedHeader.length, 2)
    return verify(hash, Buffer.concat([manifest, signedHeader, trailer]), SIGNING_KEY, signature)
  } catch {
    return false
  }
}
