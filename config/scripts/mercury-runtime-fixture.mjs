/**
 * Synthetic Mercury build outputs for proving the artifact gate. Never used by a signing path.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUILD_RECORD, POLICY_CONTRACT, TARGET, sha256 } from './mercury-runtime-artifact.mjs'

/** A minimal thin arm64 MH_EXECUTE header followed by padding. */
export function syntheticMachO(size = 4096) {
  const data = Buffer.alloc(size)
  data.writeUInt32LE(0xfeedfacf, 0)
  data.writeUInt32LE(0x0100000c, 4)
  data.writeUInt32LE(2, 12)
  return data
}

/**
 * Writes a flat unsigned bundle in the fork's layout for `pin`, with `binary` as the gateway, and
 * returns its build record. `overrides` replaces top-level build record fields.
 */
export function writeUnsignedFixture(dir, pin, binary, overrides = {}) {
  mkdirSync(dir, { recursive: true })
  const notices = pin.requiredFiles.map((name) => [name, Buffer.from(`${name} fixture text\n`)])
  const build = {
    schemaVersion: 1,
    name: 'hermes-gateway',
    version: '0.3.0',
    upstream: { repository: 'itsflownium/mercury-hermes-rust-rewrite', sha: 'c'.repeat(40) },
    fork: { repository: pin.fork.repository, sha: pin.fork.sha },
    target: TARGET,
    rust: { rustc: 'rustc 1.100.1' },
    profile: 'quirky-managed',
    features: ['quirky-managed'],
    unsupportedCapabilities: ['python_plugins', 'python_execution'],
    runtimeAuthorization: { contract: POLICY_CONTRACT, required: true, supportedVersions: [1] },
    eligibleForSigning: true,
    wireContract: { name: 'hermes-gateway-v1', version: '0.3.0' },
    minimumQuirkyBuild: '2026.1212.0',
    profileSchema: { min: 1, max: 1 },
    nativeLibraries: {
      dynamic: ['/usr/lib/libSystem.B.dylib'],
      static: [{ crate: 'ring', version: '0.17.14', links: 'ring_core_0_17_14_' }]
    },
    binary: { name: pin.binary, sha256: sha256(binary), size: binary.length },
    files: [
      { name: pin.binary, sha256: sha256(binary), size: binary.length },
      ...notices.map(([name, data]) => ({ name, sha256: sha256(data), size: data.length }))
    ],
    ...overrides
  }
  for (const [name, data] of notices) {
    writeFileSync(join(dir, name), data)
  }
  writeFileSync(join(dir, pin.binary), binary, { mode: 0o755 })
  writeFileSync(join(dir, BUILD_RECORD), `${JSON.stringify(build, null, 2)}\n`)
  return build
}

export const FIXTURE_PROVENANCE = Object.freeze({
  repository: 'zpyoung/quirky',
  sha: 'a'.repeat(40),
  ref: 'refs/heads/avatar-bots-mercury',
  workflow:
    'zpyoung/quirky/.github/workflows/mercury-runtime-release.yml@refs/heads/avatar-bots-mercury',
  runId: '1',
  runAttempt: '1',
  unsignedArtifactDigest: null
})
