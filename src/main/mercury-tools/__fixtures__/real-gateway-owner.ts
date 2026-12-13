// A real Mercury owner for tool-bridge tests: the pinned, qualified unsigned build that
// tests/tools/mercury-real-owner/fetch-qualified-gateway.sh checks by digest, run by the real
// runtime manager against a deterministic loopback model. The product never installs this build.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnProcess } from '@quirky/process-host'
import type { FakeMercuryModel } from '../../mercury/__fixtures__/fake-mercury-model'
import type { MercuryChatBinder } from '../../mercury/mercury-chat-contract'
import type { MercuryOwnerLease } from '../../mercury/mercury-owner-lease'
import { MercuryOwnerProcess } from '../../mercury/mercury-owner-process'
import {
  mercuryProfileKey,
  mercuryProfilePaths,
  type MercuryProfileRef
} from '../../mercury/mercury-profile-store'
import { MercuryRuntimeManager } from '../../mercury/mercury-runtime-manager'
import type { MercuryManifest } from '../../mercury/mercury-runtime-release'
import { MercurySessionService } from '../../mercury/mercury-session-service'

const PIN: unknown = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../../tests/tools/mercury-real-owner/qualified-unsigned-gateway.json',
        import.meta.url
      )
    ),
    'utf8'
  )
)

export const PINNED_GATEWAY_SHA256 = pinnedBinaryDigest(PIN)

function pinnedBinaryDigest(pin: unknown): string {
  const binary = typeof pin === 'object' && pin !== null && 'binary' in pin ? pin.binary : null
  const digest =
    typeof binary === 'object' && binary !== null && 'sha256' in binary ? binary.sha256 : null
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error('the qualified gateway pin names no binary digest')
  }
  return digest
}

function manifest(size: number): MercuryManifest {
  return {
    schemaVersion: 1,
    kind: 'quirky-mercury-runtime',
    version: '0.3.0',
    target: 'aarch64-apple-darwin',
    fork: {
      repository: 'zpyoung/mercury-hermes-rust-rewrite',
      sha: '3ad0896971c384471c4407f20d90213875b61f76'
    },
    wireContract: { name: 'hermes-gateway-v1', version: '0.3.0' },
    runtimeAuthorization: {
      contract: 'execution-policy-v1',
      required: true,
      supportedVersions: [1]
    },
    minimumQuirkyBuild: '2026.1212.0',
    profileSchema: { min: 1, max: 1 },
    archive: {
      name: 'mercury-gateway-quirky-managed-0.3.0.tar.gz',
      sha256: PINNED_GATEWAY_SHA256,
      size
    },
    binary: {
      path: 'hermes-gateway',
      sha256: PINNED_GATEWAY_SHA256,
      size,
      identifier: 'unsigned-protocol-build',
      teamId: 'UNSIGNED00',
      hardenedRuntime: true
    },
    files: [{ path: 'hermes-gateway', sha256: PINNED_GATEWAY_SHA256, size }]
  }
}

export async function sha256(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

export async function until(check: () => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export type RealOwnerHarness = {
  root: string
  workspace: string
  mercuryRoot: string
  /** A session service on these owners whose chats plan each bind with `binder`. */
  service(binder?: MercuryChatBinder): MercurySessionService
  /** Seeds a profile that never reaches past loopback, before its owner first starts. */
  prepare(ref: MercuryProfileRef, files?: Record<string, string>): Promise<string>
  /** A lease on the profile's owner, started if it isn't running. */
  acquire(ref: MercuryProfileRef): Promise<MercuryOwnerLease>
  /** Stops every owner and session as quitting does; the next acquire starts fresh owners on the
   *  same profile stores. */
  restart(): Promise<void>
  close(): Promise<void>
}

/** Starts owners of `binary`, which must have `expectedSha256`: the pinned build unless named. */
export async function startRealOwner(
  binary: string,
  model: FakeMercuryModel,
  expectedSha256 = PINNED_GATEWAY_SHA256,
  ownerEnv: Record<string, string> = {}
): Promise<RealOwnerHarness> {
  if ((await sha256(binary)) !== expectedSha256) {
    throw new Error(`${binary} is not the build this suite pins`)
  }
  // a short root keeps the owner's control socket path bindable
  const root = await mkdtemp('/private/tmp/mqt-')
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  const release = join(root, 'release', '0.3.0')
  await mkdir(release, { recursive: true })
  await symlink(binary, join(release, 'hermes-gateway'))
  const mercuryRoot = join(root, 'mercury')
  const pinned = manifest((await readFile(binary)).byteLength)
  const apiKey = `mq-fixture-key-${createHash('sha256').update(root).digest('hex').slice(0, 16)}`
  const startManager = (): MercuryRuntimeManager =>
    new MercuryRuntimeManager({
      mercuryRoot,
      host: { platform: 'darwin', arch: 'arm64', quirkyVersion: '2026.1213.0' },
      pinnedManifest: () => pinned,
      installedRelease: () => ({ folder: release, version: '0.3.0', current: true }),
      releaseFolder: () => release,
      // protocol tests pin the unsigned build by digest; signed verification is the product's
      verifyLaunch: async (folder, expected) => {
        if ((await sha256(join(folder, expected.binary.path))) !== expected.binary.sha256) {
          throw new Error('the pinned Mercury test build changed')
        }
      },
      startOwner: (launch) =>
        MercuryOwnerProcess.start({
          ...launch,
          spawn: (spec) =>
            spawnProcess({
              ...spec,
              env: {
                ...spec.env,
                ...ownerEnv,
                HERMES_RUST_BASE_URL: model.baseUrl,
                HERMES_RUST_MODEL: 'mq-fixture',
                HERMES_RUST_API_KEY: apiKey
              }
            })
        }),
      drainGraceMs: 3_000
    })
  let manager = startManager()
  const services: MercurySessionService[] = []
  return {
    root,
    workspace,
    mercuryRoot,
    service: (binder) => {
      const service = new MercurySessionService({
        mercuryRoot,
        acquire: (ref) => manager.acquire(ref),
        ...(binder ? { binder } : {})
      })
      services.push(service)
      return service
    },
    prepare: async (ref, files = {}) => {
      const paths = mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref))
      await mkdir(paths.dataDir, { recursive: true, mode: 0o700 })
      const settings = {
        plugin_auto_update: false,
        memory_provider: 'notes',
        approval_mode: 'smart'
      }
      await writeFile(join(paths.dataDir, 'agent-settings.json'), JSON.stringify(settings), {
        mode: 0o600
      })
      for (const [name, text] of Object.entries(files)) {
        await writeFile(join(paths.dataDir, name), text, { mode: 0o600 })
      }
      return paths.dataDir
    },
    acquire: (ref) => manager.acquire(ref),
    restart: async () => {
      await Promise.all(services.splice(0).map((service) => service.shutdown()))
      await manager.shutdown()
      manager = startManager()
    },
    close: async () => {
      model.releaseHung()
      await Promise.all(services.map((service) => service.shutdown()))
      await manager.shutdown()
      await rm(root, { recursive: true, force: true })
    }
  }
}
