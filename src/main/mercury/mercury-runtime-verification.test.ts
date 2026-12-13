import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MERCURY_REFUSED_CAPABILITIES } from '../../shared/mercury-runtime'
import type { MercuryManifest } from './mercury-runtime-release'
import { probeMercuryBuildInfo } from './mercury-runtime-verification'

const DIGEST = 'a'.repeat(64)
const roots: string[] = []

afterEach(() =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
)

const MANIFEST: MercuryManifest = {
  schemaVersion: 1,
  kind: 'quirky-mercury-runtime',
  version: '0.3.0',
  target: 'aarch64-apple-darwin',
  fork: { repository: 'zpyoung/mercury-hermes-rust-rewrite', sha: 'b'.repeat(40) },
  wireContract: { name: 'hermes-gateway-v1', version: '0.3.0' },
  runtimeAuthorization: { contract: 'execution-policy-v1', required: true, supportedVersions: [1] },
  unsupportedCapabilities: [...MERCURY_REFUSED_CAPABILITIES],
  minimumQuirkyBuild: '2026.1212.0',
  profileSchema: { min: 1, max: 1 },
  archive: { name: 'mercury.tar.gz', sha256: DIGEST, size: 10 },
  binary: {
    path: 'hermes-gateway',
    sha256: DIGEST,
    size: 4,
    identifier: 'com.zpyoung.quirky.mercury-gateway',
    teamId: '89BDXMGPG6',
    hardenedRuntime: true
  },
  files: [{ path: 'hermes-gateway', sha256: DIGEST, size: 4 }]
}

/** A stand-in binary whose `--build-info` prints `info`, the shape the fork prints. */
async function gatewayPrinting(info: unknown): Promise<{ binary: string; home: string }> {
  const root = await mkdtemp(join(tmpdir(), 'qmv-'))
  roots.push(root)
  await writeFile(join(root, 'build-info.json'), JSON.stringify(info))
  const binary = join(root, 'hermes-gateway')
  await writeFile(binary, `#!/bin/sh\nexec cat '${join(root, 'build-info.json')}'\n`)
  await chmod(binary, 0o755)
  return { binary, home: root }
}

function buildInfo(refused: readonly string[]) {
  return {
    profile: 'quirky-managed',
    protocol: 'hermes-gateway-v1',
    version: '0.3.0',
    unsupported_capabilities: refused,
    authorization: { contract: 'execution-policy-v1', required: true, supported_versions: [1] }
  }
}

describe('probeMercuryBuildInfo', () => {
  it('passes a binary that refuses exactly what its signed manifest lists', async () => {
    const { binary, home } = await gatewayPrinting(
      buildInfo([...MERCURY_REFUSED_CAPABILITIES].reverse())
    )
    await expect(
      probeMercuryBuildInfo(binary, MANIFEST, home, AbortSignal.timeout(10_000))
    ).resolves.toBeUndefined()
  })

  it('refuses a binary that leaves on a capability its manifest says it refuses', async () => {
    const { binary, home } = await gatewayPrinting(
      buildInfo(MERCURY_REFUSED_CAPABILITIES.filter((c) => c !== 'unmetered_skill_drafting'))
    )
    await expect(
      probeMercuryBuildInfo(binary, MANIFEST, home, AbortSignal.timeout(10_000))
    ).rejects.toMatchObject({ code: 'build-info' })
  })
})
