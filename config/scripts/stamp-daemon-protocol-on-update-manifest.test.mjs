import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { stampDaemonProtocol } from './stamp-daemon-protocol-on-update-manifest.mjs'

describe('macOS update manifest daemon protocol stamp', () => {
  it('preserves update assets and other vendor fields when the stamp is changed or repeated', () => {
    const manifest = `version: 2026.1210.5
files:
  - url: Quirky.zip
    sha512: asset-digest
vendor:
  daemonProtocolVersion: 53
  pinnedChannel: stable
`
    const stamped = stampDaemonProtocol(manifest, 54)
    expect(parse(stamped)).toEqual({
      version: '2026.1210.5',
      files: [{ url: 'Quirky.zip', sha512: 'asset-digest' }],
      vendor: { daemonProtocolVersion: 54, pinnedChannel: 'stable' }
    })
    expect(stampDaemonProtocol(stamped, 54)).toBe(stamped)
  })

  it('adds vendor metadata to a fresh update manifest', () => {
    expect(parse(stampDaemonProtocol('version: 2026.1210.5\n', 54))).toEqual({
      version: '2026.1210.5',
      vendor: { daemonProtocolVersion: 54 }
    })
  })
})
