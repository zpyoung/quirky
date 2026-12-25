import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyArchive } from './download-pi-bolt-release.mjs'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function release({ archive = Buffer.from('program'), listed = archive } = {}) {
  const archiveName = 'pi-bolt-linux-x64.tar.gz'
  const sums = Buffer.from(`# pi-bolt 1.0.0\n${sha256(listed)}  ${archiveName}\n`)
  return {
    archiveName,
    archive,
    sums,
    signature: sign(null, sums, privateKey),
    signingKey: publicKey.export({ type: 'spki', format: 'pem' }),
    pinnedSha256: sha256(archive)
  }
}

describe('release verification', () => {
  it('accepts the pinned archive with signed checksums', () => {
    expect(() => verifyArchive(release())).not.toThrow()
  })

  it('refuses checksums the release key did not sign', () => {
    const { signature } = release({ listed: Buffer.from('other') })

    expect(() => verifyArchive({ ...release(), signature })).toThrow('signature')
  })

  it('refuses an archive the signed checksums do not list', () => {
    expect(() => verifyArchive(release({ listed: Buffer.from('other') }))).toThrow(
      'signed checksums'
    )
  })

  it('refuses a signed archive that is not the pinned one', () => {
    expect(() => verifyArchive({ ...release(), pinnedSha256: sha256('newer') })).toThrow('pinned')
  })
})
