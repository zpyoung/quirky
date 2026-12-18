import { describe, expect, it } from 'vitest'
import type { LocalCliBuildManifest } from '../../shared/local-modules/cli-build'
import { computeLocalCliBuildId } from './build-id'
import { checkLocalCliHandshake } from './handshake-guard'

const overlays = [{ id: 'src/a.ts', digest: 'a'.repeat(64) }]
const manifest: LocalCliBuildManifest = {
  buildId: computeLocalCliBuildId(overlays, '1.0.0'),
  installedVersion: '1.0.0',
  protocols: [1],
  overlays,
  targetInstance: 'desktop-abc123'
}
const isolatedHost = { instance: 'desktop-abc123', protocol: 1, isolated: true }

describe('checkLocalCliHandshake', () => {
  it('accepts a matching isolated instance and reports the build to the host', () => {
    const decision = checkLocalCliHandshake({ manifest }, isolatedHost, 1)
    expect(decision).toEqual({
      ok: true,
      instance: 'desktop-abc123',
      handshake: { buildId: manifest.buildId, protocol: 1, instance: 'desktop-abc123' }
    })
  })

  it('refuses a host whose protocol differs', () => {
    const decision = checkLocalCliHandshake({ manifest }, { ...isolatedHost, protocol: 2 }, 1)
    expect(decision).toMatchObject({ ok: false, reason: expect.stringContaining('protocol 2') })
  })

  it('refuses a host the build was not made for, even with the flag', () => {
    const other = { ...isolatedHost, instance: 'desktop-zzz999' }
    expect(checkLocalCliHandshake({ manifest, instanceFlag: 'desktop-zzz999' }, other, 1).ok).toBe(
      false
    )
    expect(checkLocalCliHandshake({ manifest }, other, 1).ok).toBe(false)
  })

  it('refuses a production host unless --instance names it', () => {
    const production = { instance: 'desktop-abc123', protocol: 1 }
    expect(checkLocalCliHandshake({ manifest }, production, 1).ok).toBe(false)
    expect(
      checkLocalCliHandshake({ manifest, instanceFlag: 'desktop-abc123' }, production, 1).ok
    ).toBe(true)
  })

  it('refuses an unidentified host', () => {
    expect(checkLocalCliHandshake({ manifest }, { protocol: 1 }, 1).ok).toBe(false)
  })
})
