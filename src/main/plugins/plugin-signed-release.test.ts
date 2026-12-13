import { pauseFailedRelease } from './plugin-tracking'
import { writePluginCurrentPointer } from './plugin-current-pointer'
import { writePluginInstallProvenance } from './plugin-install-provenance'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import {
  signedReleaseBytes,
  verifyRelease,
  writeTracking,
  readTracking
} from './plugin-signed-release'
import type { PluginLockEntry } from '../../shared/plugins/plugin-install-lockfile'

it('requires the exact owner-selected publisher, origin, branch, commit, key and content after restart', async () => {
  const keys = generateKeyPairSync('ed25519')
  const key = () => keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const identity = {
    pluginKey: 'lab.example',
    url: 'https://example.org/repo.git',
    branch: 'releases',
    commit: 'b'.repeat(40),
    hash: 'a'.repeat(64)
  }
  const release = {
    ...identity,
    paused: false,
    publicKey: key(),
    signature: sign(null, signedReleaseBytes(identity), keys.privateKey).toString('base64')
  }
  const changed = generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'der' })
    .toString('base64')
  for (const patch of [
    { publicKey: changed },
    { branch: 'other' },
    { url: 'https://example.org/fork' },
    { hash: 'c'.repeat(64) },
    { commit: 'a'.repeat(40) },
    { pluginKey: 'lab.other' }
  ]) {
    expect(() => verifyRelease({ ...release, ...patch })).toThrow()
  }
  const root = await mkdtemp(join(tmpdir(), 'tracking-'))
  const pin: PluginLockEntry = {
    pluginKey: identity.pluginKey,
    source: { kind: 'git', url: identity.url, ref: identity.branch },
    version: '1.0.0',
    resolvedCommit: identity.commit,
    contentHash: identity.hash,
    consentFingerprint: 'reviewed',
    installedAt: 1
  }
  try {
    expect(await readTracking(root, pin)).toBeUndefined()
    await writeTracking(root, release)
    expect(await readTracking(root, pin)).toEqual(release)
    expect(await readTracking(root, { ...pin, resolvedCommit: 'c'.repeat(40) })).toBeUndefined()
    const plugin = { rootDir: join(root, identity.hash), tracking: release }
    await writePluginInstallProvenance(root, pin)
    await writePluginCurrentPointer(root, identity.hash)
    await pauseFailedRelease(plugin)
    expect(plugin.tracking.paused).toBe(true)
    expect((await readTracking(root, pin))?.paused).toBe(true)
    await writeTracking(root, release)
    await writePluginCurrentPointer(root, 'c'.repeat(64))
    await pauseFailedRelease({ ...plugin, tracking: release })
    expect((await readTracking(root, pin))?.paused).toBe(false)
    await writeTracking(root, null)
    expect(await readTracking(root, pin)).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
