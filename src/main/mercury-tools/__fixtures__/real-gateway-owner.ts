// Real Mercury owners for tool-bridge tests, against a deterministic loopback model. The build CI
// names in MERCURY_REAL_GATEWAY_PIN runs through the real runtime manager, which runs only a build
// with all nine refusals. An older pinned build runs directly, beside the manager that refuses it,
// so a suite can show a chat on it gets no tool. The product never installs any of these builds.

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnProcess } from '@quirky/process-host'
import type { PipedProcessSpec } from '@quirky/process-host/process-spec'
import type { FakeMercuryModel } from '../../mercury/__fixtures__/fake-mercury-model'
import {
  PIN,
  testManifest,
  type MercuryGatewayBuildPin
} from '../../mercury/__fixtures__/mercury-real-gateway-inputs'
import type { MercuryChatBinder } from '../../mercury/mercury-chat-contract'
import { Lease, type MercuryOwnerLease } from '../../mercury/mercury-owner-lease'
import { MercuryOwnerProcess } from '../../mercury/mercury-owner-process'
import {
  mercuryProfileKey,
  mercuryProfilePaths,
  type MercuryProfileRef
} from '../../mercury/mercury-profile-store'
import type { MercuryRuntimeFeatures } from '../../mercury/mercury-runtime-capabilities'
import { MercuryRuntimeManager } from '../../mercury/mercury-runtime-manager'
import { missingMercuryRefusals, type MercuryManifest } from '../../mercury/mercury-runtime-release'
import { MercurySessionService } from '../../mercury/mercury-session-service'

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
  /** The runtime each lease the harness handed out carried, in order. */
  runtimes: MercuryRuntimeFeatures[]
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

/** How a harness reaches its owners: what starts one, what restarts them all, what stops them. */
type OwnerControl = {
  acquire(ref: MercuryProfileRef): Promise<MercuryOwnerLease>
  restart(): Promise<void>
  stop(): Promise<void>
}

type Release = { root: string; folder: string; manifest: MercuryManifest; apiKey: string }

/** A scratch release folder holding `binary`, which must be the build `pin` names. */
async function stage(binary: string, pin: MercuryGatewayBuildPin): Promise<Release> {
  if ((await sha256(binary)) !== pin.binary.sha256) {
    throw new Error(`${binary} is not the ${pin.generation} build its pin names`)
  }
  const manifest = await testManifest(binary, pin)
  // a short root keeps the owner's control socket path bindable
  const root = await mkdtemp('/private/tmp/mqt-')
  await mkdir(join(root, 'workspace'))
  const folder = join(root, 'release', manifest.version)
  await mkdir(folder, { recursive: true })
  await symlink(binary, join(folder, manifest.binary.path))
  const apiKey = `mq-fixture-key-${createHash('sha256').update(root).digest('hex').slice(0, 16)}`
  return { root, folder, manifest, apiKey }
}

function withModel(model: FakeMercuryModel, apiKey: string, ownerEnv: Record<string, string>) {
  return (spec: PipedProcessSpec) =>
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
}

/** A manager over `release` as its one installed build, behind a digest-only launch check. */
function managerFor(
  release: Release,
  model: FakeMercuryModel,
  ownerEnv: Record<string, string> = {}
) {
  let launchChecks = 0
  const manager = new MercuryRuntimeManager({
    mercuryRoot: join(release.root, 'mercury'),
    host: { platform: 'darwin', arch: 'arm64', quirkyVersion: '2026.1213.0' },
    pinnedManifest: () => release.manifest,
    installedRelease: () => ({
      folder: release.folder,
      version: release.manifest.version,
      current: true
    }),
    releaseFolder: () => release.folder,
    // protocol tests pin the unsigned build by digest; signed verification is the product's
    verifyLaunch: async (folder, expected) => {
      launchChecks += 1
      if ((await sha256(join(folder, expected.binary.path))) !== expected.binary.sha256) {
        throw new Error('the pinned Mercury test build changed')
      }
    },
    startOwner: (launch) =>
      MercuryOwnerProcess.start({ ...launch, spawn: withModel(model, release.apiKey, ownerEnv) }),
    drainGraceMs: 3_000
  })
  return { manager, launchChecks: () => launchChecks }
}

function harness(
  release: Release,
  model: FakeMercuryModel,
  owners: OwnerControl
): RealOwnerHarness {
  const mercuryRoot = join(release.root, 'mercury')
  const services: MercurySessionService[] = []
  const runtimes: MercuryRuntimeFeatures[] = []
  const acquire = async (ref: MercuryProfileRef): Promise<MercuryOwnerLease> => {
    const lease = await owners.acquire(ref)
    runtimes.push(lease.runtime)
    return lease
  }
  return {
    root: release.root,
    workspace: join(release.root, 'workspace'),
    mercuryRoot,
    runtimes,
    service: (binder) => {
      const service = new MercurySessionService({
        mercuryRoot,
        acquire,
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
    acquire,
    restart: async () => {
      await Promise.all(services.splice(0).map((service) => service.shutdown()))
      await owners.restart()
    },
    close: async () => {
      model.releaseHung()
      await Promise.all(services.map((service) => service.shutdown()))
      await owners.stop()
      await rm(release.root, { recursive: true, force: true })
    }
  }
}

/** Starts owners of the build CI pins through the real manager, with `ownerEnv` added to each. */
export async function startRealOwner(
  binary: string,
  model: FakeMercuryModel,
  ownerEnv: Record<string, string> = {}
): Promise<RealOwnerHarness> {
  const release = await stage(binary, PIN)
  if (
    missingMercuryRefusals(release.manifest.unsupportedCapabilities).length > 0 ||
    !PIN.expect.managerLifecycle
  ) {
    throw new Error(`the ${PIN.generation} build leaves capabilities on, so no manager runs it`)
  }
  let { manager } = managerFor(release, model, ownerEnv)
  return harness(release, model, {
    acquire: (ref) => manager.acquire(ref),
    restart: async () => {
      await manager.shutdown()
      manager = managerFor(release, model, ownerEnv).manager
    },
    stop: () => manager.shutdown()
  })
}

/** What the manager does with an older build: refuse it, or the lease it wrongly handed out. */
export async function managerVerdict(
  binary: string,
  pin: MercuryGatewayBuildPin,
  model: FakeMercuryModel
): Promise<{ missingRefusals: string[]; outcome: unknown; launchChecks: number }> {
  const release = await stage(binary, pin)
  const { manager, launchChecks } = managerFor(release, model)
  try {
    const outcome: unknown = await manager
      .acquire({ executionHostId: 'ci', quirkyProfileId: 'refused', role: 'avatar' })
      .then(
        () => 'acquired',
        (error: unknown) => error
      )
    return {
      missingRefusals: missingMercuryRefusals(release.manifest.unsupportedCapabilities),
      outcome,
      launchChecks: launchChecks()
    }
  } finally {
    await manager.shutdown()
    await rm(release.root, { recursive: true, force: true })
  }
}

/** Starts owners of an older pinned build without the manager, which would refuse it: a test
 *  harness only, so a suite can show what Quirky offers a chat on such an owner. */
export async function startDirectOwner(
  binary: string,
  pin: MercuryGatewayBuildPin,
  model: FakeMercuryModel
): Promise<RealOwnerHarness> {
  const release = await stage(binary, pin)
  const mercuryRoot = join(release.root, 'mercury')
  const owners = new Map<string, Promise<MercuryOwnerProcess>>()
  const start = async (ref: MercuryProfileRef): Promise<MercuryOwnerProcess> => {
    const paths = mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref))
    for (const dir of [paths.dataDir, paths.homeDir, paths.tmpDir]) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
    }
    return MercuryOwnerProcess.start({
      binary: join(release.folder, release.manifest.binary.path),
      dataDir: paths.dataDir,
      homeDir: paths.homeDir,
      tmpDir: paths.tmpDir,
      startupTimeoutMs: 60_000,
      spawn: withModel(model, release.apiKey, {})
    })
  }
  const acquire = async (ref: MercuryProfileRef): Promise<MercuryOwnerLease> => {
    const key = mercuryProfileKey(ref)
    let owner = owners.get(key)
    if (!owner) {
      owner = start(ref)
      owners.set(key, owner)
    }
    const handle = await owner
    return new Lease(
      {
        handle,
        version: release.manifest.version,
        folder: release.folder,
        leases: new Set(),
        holds: new Map(),
        expectedExit: false,
        idleTimer: null
      },
      () => {}
    )
  }
  const stop = async (): Promise<void> => {
    const started = await Promise.allSettled(owners.values())
    owners.clear()
    await Promise.all(
      started.map((owner) => (owner.status === 'fulfilled' ? owner.value.terminate() : null))
    )
  }
  return harness(release, model, { acquire, restart: stop, stop })
}
