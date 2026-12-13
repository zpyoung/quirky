import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ArchiveDownload from '../node-runtime/runtime-archive-download'
import { ManagedRuntimeInstallation } from '../node-runtime/managed-runtime-installation'
import { resolveInstalledRuntimeRelease } from '../node-runtime/managed-runtime-release'
import {
  createMercuryManagedRuntime,
  mercuryUnavailableNote,
  type MercuryVerifier
} from './mercury-managed-runtime'
import {
  parseMercuryQualifiedRelease,
  type MercuryQualifiedRelease
} from './mercury-runtime-release'
import { MercuryVerificationError, verifyMercuryReleaseFiles } from './mercury-runtime-verification'
import { MERCURY_REFUSED_CAPABILITIES } from '../../shared/mercury-runtime'

// a failed download is retried with real delays; these cases need its final verdict only
vi.mock('../node-runtime/runtime-archive-download', async (importOriginal) => ({
  ...(await importOriginal<typeof ArchiveDownload>()),
  RUNTIME_ARCHIVE_RETRY_DELAYS_MS: []
}))

const HOST = { platform: 'darwin' as const, arch: 'arm64', quirkyVersion: '2026.1213.0' }
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const roots: string[] = []
afterEach(() =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
)

/** A flat ustar archive like the signing workflow's, gzip-compressed. */
function tarGz(files: Record<string, Buffer>): Buffer {
  const blocks: Buffer[] = []
  for (const [name, data] of Object.entries(files).sort()) {
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write(
      `${(name === 'hermes-gateway' ? 0o755 : 0o644).toString(8).padStart(7, '0')}\0`,
      100
    )
    header.write('0000000\0', 108)
    header.write('0000000\0', 116)
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('00000000000\0', 136)
    header.fill(0x20, 148, 156)
    header[156] = 0x30
    header.write('ustar\0', 257, 'latin1')
    header.write('00', 263, 'latin1')
    const sum = header.reduce((total, byte) => total + byte, 0)
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

function signedRelease(version: string): { release: MercuryQualifiedRelease; archive: Buffer } {
  const files = {
    'hermes-gateway': Buffer.from(`#!/bin/sh\necho mercury ${version}\n`),
    'RELIQUARY-NOTICE': Buffer.from('notice\n')
  }
  const archive = tarGz(files)
  const binary = files['hermes-gateway']
  const release = parseMercuryQualifiedRelease({
    tag: `mercury-gateway-v${version}`,
    manifest: {
      schemaVersion: 1,
      kind: 'quirky-mercury-runtime',
      version,
      target: 'aarch64-apple-darwin',
      fork: { repository: 'zpyoung/mercury-hermes-rust-rewrite', sha: 'd'.repeat(40) },
      wireContract: { name: 'hermes-gateway-v1', version },
      runtimeAuthorization: {
        contract: 'execution-policy-v1',
        required: true,
        supportedVersions: [1]
      },
      unsupportedCapabilities: [...MERCURY_REFUSED_CAPABILITIES],
      minimumQuirkyBuild: '2026.1212.0',
      profileSchema: { min: 1, max: 1 },
      archive: {
        name: `mercury-gateway-${version}-darwin-arm64.tar.gz`,
        sha256: sha256(archive),
        size: archive.length
      },
      binary: {
        path: 'hermes-gateway',
        sha256: sha256(binary),
        size: binary.length,
        identifier: 'com.zpyoung.quirky.mercury-gateway',
        teamId: '89BDXMGPG6',
        hardenedRuntime: true
      },
      files: Object.entries(files).map(([path, data]) => ({
        path,
        sha256: sha256(data),
        size: data.length
      }))
    }
  })
  if (!release) {
    throw new Error('fixture manifest did not parse')
  }
  return { release, archive }
}

async function hostFolder(): Promise<string> {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'quirky-mercury-install-'))
  roots.push(dataDirectory)
  return dataDirectory
}

function installationOn(
  dataDirectory: string,
  release: MercuryQualifiedRelease | null,
  serve: () => Promise<Response>,
  signature: 'valid' | 'invalid' = 'valid'
) {
  const verify: MercuryVerifier = async (folder, manifest, mode, signal) => {
    expect(mode).toBe('install')
    await verifyMercuryReleaseFiles(folder, manifest, signal)
    if (signature === 'invalid') {
      throw new MercuryVerificationError('untrusted-signature', "Mercury's signature failed.")
    }
  }
  const fetcher = vi.fn(serve)
  const installation = new ManagedRuntimeInstallation(
    'mercury',
    createMercuryManagedRuntime(release, HOST, verify),
    {
      dataDirectory,
      findExternal: async () => null,
      readNotes: () => mercuryUnavailableNote(release, HOST),
      fence: (work) => work(),
      fetcher
    }
  )
  const settled = async () => {
    for (;;) {
      const state = await installation.status()
      const phase = state.operation?.phase
      if (phase === 'succeeded' || phase === 'failed' || phase === 'cancelled') {
        return state
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  return { installation, settled, fetcher, root: join(dataDirectory, 'agent-runtimes', 'mercury') }
}

const ok = (body: Buffer) => async () => new Response(new Uint8Array(body))

describe('installing the managed Mercury runtime', () => {
  it('offers no install and fetches nothing until a signed release is pinned', async () => {
    const { installation, fetcher } = installationOn(await hostFolder(), null, ok(Buffer.alloc(0)))
    const state = await installation.status()
    expect(state).toMatchObject({ available: false, version: null, source: null })
    expect(state.unavailableReason).toMatch(/No signed Mercury release/)
    expect(() => installation.install()).toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('installs the pinned release on first use and never runs an outside copy', async () => {
    const { release, archive } = signedRelease('0.3.0')
    const { installation, settled, root } = installationOn(await hostFolder(), release, ok(archive))
    installation.install()
    const state = await settled()
    expect(state).toMatchObject({
      installedVersion: '0.3.0',
      installedCurrent: true,
      source: 'managed'
    })
    expect(state.operation?.phase).toBe('succeeded')
    expect(await readFile(join(root, '0.3.0', 'hermes-gateway'), 'utf8')).toContain('mercury 0.3.0')
  })

  it.each([
    ['offline', 'valid', /network/],
    ['a truncated archive', 'valid', /didn't match/],
    ['an invalid signature', 'invalid', /signature/]
  ] as const)(
    'keeps the prior working installation after %s',
    async (failure, signature, message) => {
      const dataDirectory = await hostFolder()
      const old = signedRelease('0.2.0')
      const first = installationOn(dataDirectory, old.release, ok(old.archive))
      first.installation.install()
      expect((await first.settled()).operation?.phase).toBe('succeeded')
      const next = signedRelease('0.3.0')
      const serve =
        failure === 'offline'
          ? async () => {
              throw new TypeError('fetch failed')
            }
          : failure === 'a truncated archive'
            ? ok(next.archive.subarray(0, -20))
            : ok(next.archive)
      const upgrade = installationOn(dataDirectory, next.release, serve, signature)
      upgrade.installation.install()
      const state = await upgrade.settled()
      expect(state.operation?.phase).toBe('failed')
      expect(state.operation?.error).toMatch(message)
      expect(state).toMatchObject({ installedVersion: '0.2.0', installedCurrent: false })
      expect(resolveInstalledRuntimeRelease(upgrade.root, null).release?.version).toBe('0.2.0')
      expect(await readFile(join(upgrade.root, '0.2.0', 'hermes-gateway'), 'utf8')).toContain(
        'mercury 0.2.0'
      )
    }
  )
})
