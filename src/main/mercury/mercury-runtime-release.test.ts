import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  mercuryIncompatibility,
  mercuryRuntimePin,
  parseMercuryQualifiedRelease,
  type MercuryHost
} from './mercury-runtime-release'
import { MERCURY_QUALIFIED_RELEASE } from './mercury-qualified-release'
import { MERCURY_REFUSED_CAPABILITIES } from '../../shared/mercury-runtime'

const DIGEST = 'c'.repeat(64)
const HOST: MercuryHost = { platform: 'darwin', arch: 'arm64', quirkyVersion: '2026.1213.0' }

function release(manifest: Record<string, unknown> = {}) {
  return {
    tag: 'mercury-gateway-v0.3.0',
    manifest: {
      schemaVersion: 1,
      kind: 'quirky-mercury-runtime',
      version: '0.3.0',
      target: 'aarch64-apple-darwin',
      fork: { repository: 'zpyoung/mercury-hermes-rust-rewrite', sha: 'd'.repeat(40) },
      wireContract: { name: 'hermes-gateway-v1', version: '0.3.0' },
      runtimeAuthorization: {
        contract: 'execution-policy-v1',
        required: true,
        supportedVersions: [1]
      },
      unsupportedCapabilities: [...MERCURY_REFUSED_CAPABILITIES],
      minimumQuirkyBuild: '2026.1212.0',
      profileSchema: { min: 1, max: 1 },
      archive: { name: 'mercury-gateway-0.3.0-darwin-arm64.tar.gz', sha256: DIGEST, size: 1000 },
      binary: {
        path: 'hermes-gateway',
        sha256: DIGEST,
        size: 900,
        unsignedSha256: 'e'.repeat(64),
        identifier: 'com.zpyoung.quirky.mercury-gateway',
        teamId: '89BDXMGPG6',
        hardenedRuntime: true
      },
      files: [
        { path: 'hermes-gateway', sha256: DIGEST, size: 900 },
        { path: 'RELIQUARY-NOTICE', sha256: 'f'.repeat(64), size: 12 }
      ],
      ...manifest
    }
  }
}

describe('Mercury qualified release', () => {
  it('pins the signed 0.3.0 fork release, offered only on Apple silicon', () => {
    expect(MERCURY_QUALIFIED_RELEASE?.tag).toBe('quirky-mercury-0.3.0-5c61908b4130')
    expect(MERCURY_QUALIFIED_RELEASE?.manifest).toMatchObject({
      version: '0.3.0',
      fork: { sha: '5c61908b4130405909786b1bfe79191d37ebf374' },
      archive: {
        sha256: '42cc58c7fcfd6b5d42c1bda0fa965c37d91b052ad976009aeecaef2ee25d1adb',
        size: 24803518
      },
      binary: {
        sha256: '4b57952ca2197a5b33b5ebf729be53c2947c3c58a0952b4e0c0dad61338b023d',
        teamId: '89BDXMGPG6'
      }
    })
    expect(mercuryIncompatibility(MERCURY_QUALIFIED_RELEASE, HOST)).toBeNull()
    expect(mercuryIncompatibility(MERCURY_QUALIFIED_RELEASE, { ...HOST, platform: 'linux' })).toBe(
      'unsupported-platform'
    )
    expect(mercuryIncompatibility(null, HOST)).toBe('not-pinned')
  })

  it('refuses a manifest whose binary record disagrees with its file list or fork', () => {
    expect(parseMercuryQualifiedRelease(release())).not.toBeNull()
    expect(
      parseMercuryQualifiedRelease(
        release({ files: [{ path: 'hermes-gateway', sha256: 'a'.repeat(64), size: 900 }] })
      )
    ).toBeNull()
    expect(
      parseMercuryQualifiedRelease(
        release({ fork: { repository: 'someone/else', sha: 'd'.repeat(40) } })
      )
    ).toBeNull()
    expect(parseMercuryQualifiedRelease({ ...release(), tag: '../latest' })).toBeNull()
  })

  it("refuses the fork's qualified unsigned build, so it can never be pinned or installed", () => {
    // byte-for-byte the detached manifest of the #996 qualified artifact the real-owner CI runs
    const unsigned: unknown = JSON.parse(
      readFileSync(
        new URL('./__fixtures__/qualified-unsigned-manifest.json', import.meta.url),
        'utf8'
      )
    )
    expect(
      parseMercuryQualifiedRelease({ tag: 'mercury-gateway-v0.3.0', manifest: unsigned })
    ).toBeNull()
  })

  it.each([
    [{ ...HOST, arch: 'x64' }, {}, 'unsupported-platform'],
    [HOST, { target: 'x86_64-apple-darwin' }, 'unsupported-platform'],
    [{ ...HOST, quirkyVersion: '2026.1201.4' }, {}, 'quirky-too-old'],
    [{ ...HOST, quirkyVersion: '0.0.0-dev' }, {}, 'quirky-too-old'],
    [HOST, { wireContract: { name: 'hermes-gateway-v2', version: '1' } }, 'wire-contract'],
    [
      HOST,
      {
        runtimeAuthorization: {
          contract: 'execution-policy-v1',
          required: false,
          supportedVersions: [1]
        }
      },
      'execution-policy'
    ],
    [
      HOST,
      {
        runtimeAuthorization: {
          contract: 'execution-policy-v1',
          required: true,
          supportedVersions: [2]
        }
      },
      'execution-policy'
    ],
    [
      HOST,
      {
        unsupportedCapabilities: MERCURY_REFUSED_CAPABILITIES.filter(
          (capability) => capability !== 'reliquary_memory'
        )
      },
      'refused-capabilities'
    ],
    [
      HOST,
      { unsupportedCapabilities: [...MERCURY_REFUSED_CAPABILITIES, 'remote_skill_hub'] },
      null
    ],
    [HOST, { profileSchema: { min: 2, max: 3 } }, 'profile-schema'],
    [HOST, {}, null]
  ])('host %o with %o is %s', (host, manifest, expected) => {
    const parsed = parseMercuryQualifiedRelease(release(manifest))
    expect(parsed).not.toBeNull()
    expect(mercuryIncompatibility(parsed, host)).toBe(expected)
  })

  it('downloads the immutable fork release asset the manifest digest pins', () => {
    const parsed = parseMercuryQualifiedRelease(release())
    expect(parsed && mercuryRuntimePin(parsed)).toEqual({
      version: '0.3.0',
      url: 'https://github.com/zpyoung/mercury-hermes-rust-rewrite/releases/download/mercury-gateway-v0.3.0/mercury-gateway-0.3.0-darwin-arm64.tar.gz',
      archiveSha256: DIGEST,
      archiveBytes: 1000,
      format: 'tar.gz',
      executables: ['hermes-gateway']
    })
  })
})
