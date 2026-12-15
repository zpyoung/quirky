import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lock } from 'proper-lockfile'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MercuryOwnerStartError,
  type MercuryOwnerExit,
  type MercuryOwnerLaunch
} from './mercury-owner-process'
import {
  mercuryProfileKey,
  mercuryProfilePaths,
  type MercuryProfileRef
} from './mercury-profile-store'
import {
  MercuryRuntimeManager,
  MercuryRuntimeUnavailableError,
  type MercuryOwnerHandle
} from './mercury-runtime-manager'
import type { MercuryManifest } from './mercury-runtime-release'
import { MERCURY_REFUSED_CAPABILITIES } from '../../shared/mercury-runtime'

const AVATAR: MercuryProfileRef = {
  executionHostId: 'local',
  quirkyProfileId: 'p1',
  role: 'avatar'
}
const BOT: MercuryProfileRef = { ...AVATAR, role: 'bot', botId: 'bot-7f3a' }
const DIGEST = 'a'.repeat(64)
const roots: string[] = []

afterEach(() =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
)

function manifest(version: string, profileSchema = { min: 1, max: 1 }): MercuryManifest {
  return {
    schemaVersion: 1,
    kind: 'quirky-mercury-runtime',
    version,
    target: 'aarch64-apple-darwin',
    fork: { repository: 'zpyoung/mercury-hermes-rust-rewrite', sha: 'b'.repeat(40) },
    wireContract: { name: 'hermes-gateway-v1', version },
    runtimeAuthorization: {
      contract: 'execution-policy-v1',
      required: true,
      supportedVersions: [1]
    },
    unsupportedCapabilities: [...MERCURY_REFUSED_CAPABILITIES],
    minimumQuirkyBuild: '2026.1212.0',
    profileSchema,
    archive: { name: `mercury-gateway-${version}-darwin-arm64.tar.gz`, sha256: DIGEST, size: 10 },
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
}

class FakeOwner implements MercuryOwnerHandle {
  readonly identity: MercuryOwnerHandle['identity']
  readonly exited: Promise<MercuryOwnerExit>
  running = true
  readonly drains: number[] = []
  /** Set to make drain fail without the process exiting: an unconfirmed stop. */
  drainFails = false
  /** Set to hold the next ticket mint until resolved. */
  mintGate: Promise<void> | null = null
  private settle: (exit: MercuryOwnerExit) => void = () => {}

  constructor(
    readonly launch: MercuryOwnerLaunch,
    epoch: number
  ) {
    this.identity = {
      profileId: launch.dataDir,
      instanceId: `instance-${epoch}`,
      authorityEpoch: epoch,
      httpUrl: 'http://127.0.0.1:4100',
      websocketUrl: 'ws://127.0.0.1:4100/api/ws',
      runtime: {
        capabilities: ['execution-policy-v1'],
        mcpSessionBinding: null,
        spendBudget: null,
        ignored: []
      }
    }
    this.exited = new Promise((resolve) => (this.settle = resolve))
  }

  async mintSessionTicket() {
    await this.mintGate
    return {
      ticket: 'one-use',
      instanceId: this.identity.instanceId,
      authorityEpoch: this.identity.authorityEpoch,
      expiresAt: Date.now() + 30_000
    }
  }

  async drain(graceMs: number): Promise<'drained'> {
    this.drains.push(graceMs)
    if (this.drainFails) {
      throw new Error('drain refused')
    }
    this.exit(0)
    return 'drained'
  }

  async terminate(): Promise<void> {
    this.exit(null)
  }

  exit(code: number | null): void {
    if (this.running) {
      this.running = false
      this.settle({ code, signal: null })
    }
  }
}

async function rig(
  options: { idleMs?: number; pinned?: MercuryManifest | null; native?: boolean } = {}
) {
  const root = await mkdtemp(join(tmpdir(), 'quirky-mercury-manager-'))
  roots.push(root)
  const releases = join(root, 'agent-runtimes', 'mercury')
  const mercuryRoot = join(root, 'mercury')
  let pinned: MercuryManifest | null =
    options.pinned === undefined ? manifest('1.0.0') : options.pinned
  const owners: FakeOwner[] = []
  const probe: { owner: 'none' | 'in-use' } = { owner: 'none' }
  const refuse: { count: number; binaryIncludes: string | null } = {
    count: 0,
    binaryIncludes: null
  }
  const addRelease = async (version: string) => {
    await mkdir(join(releases, version), { recursive: true })
    await writeFile(join(releases, version, 'hermes-gateway'), 'bin!')
  }
  if (pinned) {
    await addRelease(pinned.version)
  }
  const startOwner = vi.fn(async (launch: MercuryOwnerLaunch): Promise<MercuryOwnerHandle> => {
    // overlapping starts must be joined, not repeated
    await new Promise((resolve) => setTimeout(resolve, 20))
    if (
      refuse.count > 0 ||
      (refuse.binaryIncludes && launch.binary.includes(refuse.binaryIncludes))
    ) {
      refuse.count = Math.max(0, refuse.count - 1)
      throw new MercuryOwnerStartError('exited', 'address already in use')
    }
    const owner = new FakeOwner(launch, owners.length + 1)
    owners.push(owner)
    return owner
  })
  const verifyLaunch = vi.fn(async () => {})
  const manager = new MercuryRuntimeManager({
    mercuryRoot,
    host: { platform: 'darwin', arch: 'arm64', quirkyVersion: '2026.1213.0' },
    pinnedManifest: () => pinned,
    installedRelease: () =>
      pinned
        ? { folder: join(releases, pinned.version), version: pinned.version, current: true }
        : null,
    releaseFolder: (version) => join(releases, version),
    verifyLaunch,
    startOwner,
    providerRoute: options.native
      ? async () => ({
          baseUrl: 'http://127.0.0.1:8000/r/test/v1/responses',
          model: 'gpt-5.5',
          token: 'test-only',
          native: true,
          revoke: vi.fn()
        })
      : undefined,
    probeOwner: async () => probe.owner,
    idleMs: options.idleMs ?? 60_000
  })
  const paths = (ref: MercuryProfileRef) => mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref))
  const storeState = async (ref: MercuryProfileRef) =>
    JSON.parse(await readFile(join(paths(ref).root, 'quirky-store.json'), 'utf8'))
  return {
    manager,
    owners,
    startOwner,
    verifyLaunch,
    refuse,
    probe,
    paths,
    storeState,
    addRelease,
    pin: async (next: MercuryManifest | null) => {
      pinned = next
      if (next) {
        await addRelease(next.version)
      }
    }
  }
}

const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'acquired',
    (error: unknown) =>
      error instanceof MercuryRuntimeUnavailableError ? error.reason : String(error)
  )
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('MercuryRuntimeManager', () => {
  it('refuses a native connection on an older release or when its owner lacks the advertised support', async () => {
    const legacy = await rig({ native: true })
    expect(await reasonOf(legacy.manager.acquire(AVATAR))).toBe('start-failed')
    expect(legacy.owners).toEqual([])

    const newer = await rig({
      native: true,
      pinned: { ...manifest('1.1.0'), features: ['quirky-native-providers-v1'] }
    })
    expect(await reasonOf(newer.manager.acquire(AVATAR))).toBe('start-failed')
    expect(newer.owners[0]?.running).toBe(false)
    expect(newer.manager.describe().runningOwners).toBe(0)
  })

  it('starts one owner for racing acquires and none for dormant profiles', async () => {
    const { manager, startOwner } = await rig()
    const [first, second] = await Promise.all([manager.acquire(AVATAR), manager.acquire(AVATAR)])
    expect(startOwner).toHaveBeenCalledTimes(1)
    expect(first.instanceId).toBe(second.instanceId)
    expect(manager.describe().runningOwners).toBe(1)
    await manager.acquire(BOT)
    expect(startOwner).toHaveBeenCalledTimes(2)
    expect(manager.describe().runningOwners).toBe(2)
  })

  it('keeps the owner when a viewer leaves and reclaims it only once holds settle', async () => {
    const { manager, owners } = await rig({ idleMs: 40 })
    const viewer = await manager.acquire(AVATAR)
    const worker = await manager.acquire(AVATAR)
    const retired = vi.fn()
    worker.onRetired(retired)
    const releaseHold = worker.hold('admission unresolved')
    viewer.release()
    await wait(120)
    expect(owners[0]?.running).toBe(true)
    releaseHold()
    releaseHold()
    await wait(120)
    expect(owners[0]?.running).toBe(false)
    expect(retired).toHaveBeenCalledWith({ reason: 'idle' })
  })

  it('retires leases on a crash, fences their tickets and restarts on the next acquire', async () => {
    const { manager, owners } = await rig()
    const lease = await manager.acquire(AVATAR)
    const retired = vi.fn()
    lease.onRetired(retired)
    owners[0]?.exit(1)
    await wait(0)
    expect(retired).toHaveBeenCalledWith({ reason: 'crashed' })
    expect(await reasonOf(lease.mintPrivateTicket())).toBe('stopping')
    const next = await manager.acquire(AVATAR)
    expect(next.authorityEpoch).toBe(2)
  })

  it('bounds start attempts on a port conflict and stops retrying until repaired', async () => {
    const { manager, startOwner, refuse } = await rig()
    refuse.count = 5
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('start-failed')
    expect(startOwner).toHaveBeenCalledTimes(2)
    expect(manager.describe().fault).toMatch(/didn't start/)
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('start-failed')
    expect(startOwner).toHaveBeenCalledTimes(2)
    refuse.count = 0
    manager.clearFaults()
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('acquired')
    expect(manager.describe().fault).toBeNull()
  })

  it('latches a crash loop after repeated crashes instead of restarting forever', async () => {
    const { manager, owners, startOwner } = await rig()
    for (let crash = 0; crash < 3; crash += 1) {
      await manager.acquire(AVATAR)
      owners.at(-1)?.exit(1)
      await wait(0)
    }
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('crash-loop')
    expect(startOwner).toHaveBeenCalledTimes(3)
    expect(manager.describe().fault).toMatch(/stopped restarting/)
  })

  it('drains owners before an upgrade and snapshots the store before a schema upgrade', async () => {
    const { manager, owners, pin, paths, storeState } = await rig()
    const lease = await manager.acquire(AVATAR)
    const retired = vi.fn()
    lease.onRetired(retired)
    await writeFile(join(paths(AVATAR).dataDir, 'mercury.db'), 'schema-1 rows')
    await pin(manifest('2.0.0', { min: 1, max: 2 }))
    await manager.activateInstalledRelease()
    expect(owners[0]?.drains).toEqual([15_000])
    expect(retired).toHaveBeenCalledWith({ reason: 'upgrade' })
    const upgraded = await manager.acquire(AVATAR)
    expect(upgraded.runtimeVersion).toBe('2.0.0')
    expect(owners[1]?.launch.binary).toContain(join('2.0.0', 'hermes-gateway'))
    const backups = await readdir(join(paths(AVATAR).root, 'backups'))
    expect(backups).toHaveLength(1)
    expect(
      await readFile(join(paths(AVATAR).root, 'backups', backups[0] ?? '', 'mercury.db'), 'utf8')
    ).toBe('schema-1 rows')
    expect(await storeState(AVATAR)).toEqual({ storeSchema: 2, runtimeVersion: '2.0.0' })
  })

  it('rolls back a release that fails activation onto the prior release and its store', async () => {
    const { manager, owners, pin, paths, refuse, storeState } = await rig()
    await manager.acquire(AVATAR)
    await writeFile(join(paths(AVATAR).dataDir, 'mercury.db'), 'schema-1 rows')
    await pin(manifest('2.0.0', { min: 1, max: 2 }))
    await manager.activateInstalledRelease()
    refuse.binaryIncludes = join('2.0.0', 'hermes-gateway')
    const lease = await manager.acquire(AVATAR)
    expect(lease.runtimeVersion).toBe('1.0.0')
    expect(owners.at(-1)?.launch.binary).toContain(join('1.0.0', 'hermes-gateway'))
    expect(await storeState(AVATAR)).toEqual({ storeSchema: 1, runtimeVersion: '1.0.0' })
    expect(await readFile(join(paths(AVATAR).dataDir, 'mercury.db'), 'utf8')).toBe('schema-1 rows')
  })

  it('refuses an incompatible database downgrade and leaves the store untouched', async () => {
    const { manager, startOwner, paths } = await rig({
      pinned: manifest('1.0.0', { min: 1, max: 2 })
    })
    const { root, dataDir } = paths(AVATAR)
    await mkdir(dataDir, { recursive: true })
    await writeFile(join(dataDir, 'mercury.db'), 'schema-3 rows')
    await writeFile(
      join(root, 'quirky-store.json'),
      JSON.stringify({ storeSchema: 3, runtimeVersion: '9.0.0' })
    )
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('store-incompatible')
    expect(startOwner).not.toHaveBeenCalled()
    expect(await readFile(join(dataDir, 'mercury.db'), 'utf8')).toBe('schema-3 rows')
    expect(manager.describe().fault).toMatch(/kept the data unchanged/)
  })

  it('drains every owner within the quit barrier and refuses later starts', async () => {
    const { manager, owners } = await rig()
    await Promise.all([manager.acquire(AVATAR), manager.acquire(BOT)])
    await manager.shutdown()
    expect(owners.map((owner) => owner.drains)).toEqual([[12_000], [12_000]])
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('stopping')
  })

  it('stops every owner before removal changes the files and reopens afterwards', async () => {
    const { manager, owners } = await rig()
    await manager.acquire(AVATAR)
    let duringWork = ''
    await manager.withOwnersStopped('removed', async () => {
      expect(owners[0]?.running).toBe(false)
      duringWork = await reasonOf(manager.acquire(AVATAR))
    })
    expect(duringWork).toBe('stopping')
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('acquired')
  })

  it('leaves a profile another live owner holds untouched, then recovers once it is free', async () => {
    const { manager, startOwner, probe, paths } = await rig({
      pinned: manifest('2.0.0', { min: 1, max: 2 })
    })
    const { root, dataDir } = paths(AVATAR)
    await mkdir(dataDir, { recursive: true })
    await writeFile(join(dataDir, 'mercury.db'), 'admitted turn awaiting reconciliation')
    const state = JSON.stringify({ storeSchema: 1, runtimeVersion: '1.0.0' })
    await writeFile(join(root, 'quirky-store.json'), state)
    probe.owner = 'in-use'
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('profile-in-use')
    expect(startOwner).not.toHaveBeenCalled()
    // no backup, no seeded settings, no store record: nothing changed under the other owner
    expect((await readdir(root)).sort()).toEqual(['data', 'quirky-store.json'])
    expect(await readdir(dataDir)).toEqual(['mercury.db'])
    expect(await readFile(join(root, 'quirky-store.json'), 'utf8')).toBe(state)
    expect(manager.describe().fault).toBeNull()
    probe.owner = 'none'
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('acquired')
  })

  it('makes a reacquire from a retirement listener wait for the drain, not race it', async () => {
    const { manager, owners, pin } = await rig()
    const lease = await manager.acquire(AVATAR)
    const reacquired: { version: Promise<string> | null } = { version: null }
    lease.onRetired(() => {
      reacquired.version = manager.acquire(AVATAR).then((next) => next.runtimeVersion)
    })
    await pin(manifest('2.0.0'))
    await manager.activateInstalledRelease()
    expect(await reacquired.version).toBe('2.0.0')
    expect(owners).toHaveLength(2)
    expect(owners[0]?.running).toBe(false)
  })

  it('leaves activation to another Quirky process holding the profile lock', async () => {
    const { manager, startOwner, paths } = await rig()
    await mkdir(paths(AVATAR).root, { recursive: true })
    const release = await lock(join(paths(AVATAR).root, 'activation'), { realpath: false })
    try {
      expect(await reasonOf(manager.acquire(AVATAR))).toBe('profile-in-use')
      expect(startOwner).not.toHaveBeenCalled()
    } finally {
      await release()
    }
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('acquired')
  })

  it('keeps files and the profile in place when a drain is not confirmed', async () => {
    const { manager, owners, startOwner } = await rig()
    await manager.acquire(AVATAR)
    const owner = owners[0]
    if (!owner) {
      throw new Error('no owner started')
    }
    owner.drainFails = true
    const work = vi.fn(async () => {})
    await expect(manager.withOwnersStopped('removed', work)).rejects.toThrow(/did not confirm/)
    expect(work).not.toHaveBeenCalled()
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('profile-in-use')
    expect(startOwner).toHaveBeenCalledTimes(1)
  })

  it('refuses a ticket whose lease was released while it was being minted', async () => {
    const { manager, owners } = await rig()
    const lease = await manager.acquire(AVATAR)
    let open = (): void => {}
    const owner = owners[0]
    if (owner) {
      owner.mintGate = new Promise((resolve) => {
        open = () => resolve()
      })
    }
    const minted = reasonOf(lease.mintPrivateTicket())
    lease.release()
    open()
    expect(await minted).toBe('stopping')
  })

  it('starts nothing without a signed pin', async () => {
    const { manager, startOwner } = await rig({ pinned: null })
    expect(await reasonOf(manager.acquire(AVATAR))).toBe('not-pinned')
    expect(startOwner).not.toHaveBeenCalled()
  })

  it('verifies a release before its first launch and when its binary changes', async () => {
    const { manager, owners, verifyLaunch } = await rig()
    await manager.acquire(AVATAR)
    owners[0]?.exit(1)
    await wait(0)
    await manager.acquire(AVATAR)
    expect(verifyLaunch).toHaveBeenCalledTimes(1)
    owners[1]?.exit(1)
    await wait(5)
    await writeFile(owners[0]?.launch.binary ?? '', 'swapped binary')
    await manager.acquire(AVATAR)
    expect(verifyLaunch).toHaveBeenCalledTimes(2)
  })
})

describe('mercuryProfileKey', () => {
  it('scopes a profile by host, Quirky profile, role and bot id, and rejects unsafe ids', () => {
    const keys = new Set([
      mercuryProfileKey(AVATAR),
      mercuryProfileKey(BOT),
      mercuryProfileKey({ ...BOT, quirkyProfileId: 'p2' }),
      mercuryProfileKey({ ...BOT, executionHostId: 'ssh-host' })
    ])
    expect(keys.size).toBe(4)
    expect([...keys].every((key) => /^[0-9a-f]{24}$/.test(key))).toBe(true)
    expect(() => mercuryProfileKey({ ...BOT, botId: '../avatar' })).toThrow()
    expect(() => mercuryProfileKey({ ...BOT, botId: 'My Bot' })).toThrow()
  })
})
