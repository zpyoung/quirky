import { createPublicKey, verify } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  PLUGIN_COMMIT_PATTERN,
  isAllowedPluginGitUrl,
  type PluginLockEntry
} from '../../shared/plugins/plugin-install-lockfile'
import { isQualifiedPluginKey, type PluginManifest } from '../../shared/plugins/plugin-manifest'
import { writePluginFileAtomically } from './plugin-atomic-file-write'

export const releaseIdentity = z.strictObject({
  pluginKey: z.string().refine(isQualifiedPluginKey),
  url: z.string().max(4096).refine(isAllowedPluginGitUrl),
  branch: z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_./-]*$/)
    .refine((x) => !x.includes('..')),
  commit: z.string().regex(PLUGIN_COMMIT_PATTERN),
  hash: z.string().regex(/^[a-f0-9]{64}$/)
})
export type ReleaseIdentity = z.infer<typeof releaseIdentity>
const record = releaseIdentity.extend({
  publicKey: z.string().length(60).base64(),
  signature: z.string().length(88).base64(),
  paused: z.boolean()
})
export type TrackingRecord = z.infer<typeof record>
export function signedReleaseBytes({ pluginKey, url, branch, commit, hash }: ReleaseIdentity) {
  return Buffer.from(JSON.stringify(['quirky.release.v1', pluginKey, url, branch, commit, hash]))
}
export function verifyRelease(input: unknown): TrackingRecord {
  const release = record.parse(input)
  const key = createPublicKey({
    key: Buffer.from(release.publicKey, 'base64'),
    type: 'spki',
    format: 'der'
  })
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    !verify(null, signedReleaseBytes(release), key, Buffer.from(release.signature, 'base64'))
  ) {
    throw new Error('Invalid release signature')
  }
  return release
}
export function releasePermissions(manifest: PluginManifest) {
  const { version: _, description: _description, name: _name, ...permissions } = manifest
  return JSON.stringify(permissions)
}
export function trackingOrigin(release: TrackingRecord, manifest: PluginManifest) {
  return JSON.stringify([
    'signed',
    release.url,
    release.branch,
    release.publicKey,
    releasePermissions(manifest)
  ])
}
function path(pluginDir: string) {
  return join(pluginDir, '.tracking.json')
}
export async function writeTracking(dir: string, release: TrackingRecord | null) {
  if (!release) {
    await rm(path(dir), { force: true })
    return
  }
  await writePluginFileAtomically(path(dir), JSON.stringify(verifyRelease(release)), {
    mode: 0o600
  })
}
export async function readTracking(dir: string, pin: PluginLockEntry) {
  if (pin.source.kind !== 'git') {
    return
  }
  try {
    const release = verifyRelease(JSON.parse(await readFile(path(dir), 'utf8')))
    if (
      release.pluginKey === pin.pluginKey &&
      release.url === pin.source.url &&
      release.hash === pin.contentHash &&
      release.commit === pin.resolvedCommit
    ) {
      return release
    }
  } catch {
    // An absent or unverifiable tracking record falls back to exact-content consent.
  }
  return undefined
}
