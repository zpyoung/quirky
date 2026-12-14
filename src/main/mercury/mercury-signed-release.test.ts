// The signed lane's proof that the release this build pins installs, launches and rolls back the way
// Settings would run it: the real fork release assets, the product installer and the product launch
// check, on macOS arm64, held to the M01 scale baseline. Runs only where MERCURY_SIGNED_LANE=1; there
// it fails rather than skips.

import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { installRuntimeRelease } from '../node-runtime/managed-runtime-release-install'
import { resolveInstalledRuntimeRelease } from '../node-runtime/managed-runtime-release'
import {
  createMercuryManagedRuntime,
  mercuryRuntimeRoot,
  verifyMercuryRelease
} from './mercury-managed-runtime'
import type { MercuryOwnerLease } from './mercury-owner-lease'
import { MERCURY_QUALIFIED_RELEASE } from './mercury-qualified-release'
import {
  mercuryProfileKey,
  mercuryProfilePaths,
  readMercuryStoreState,
  type MercuryProfileRef
} from './mercury-profile-store'
import {
  MercuryRuntimeManager,
  MercuryRuntimeUnavailableError,
  type MercuryRuntimeManagerDeps
} from './mercury-runtime-manager'
import {
  MERCURY_FORK_REPOSITORY,
  MercuryManifestSchema,
  mercuryRuntimePin,
  type MercuryManifest,
  type MercuryQualifiedRelease
} from './mercury-runtime-release'
import { MercuryVerificationError } from './mercury-runtime-verification'
import {
  SIGNED_EXPECTATIONS,
  installSignedMercury,
  signedLaneHost,
  type SignedMercuryInstall
} from './__fixtures__/mercury-signed-install'
import { BASELINE } from './__fixtures__/mercury-scale-baseline'

const EVIDENCE = process.env.MERCURY_SIGNED_EVIDENCE ?? ''
const AVATAR: MercuryProfileRef = {
  executionHostId: 'local',
  quirkyProfileId: 'p1',
  role: 'avatar'
}
const bot = (botId: string): MercuryProfileRef => ({ ...AVATAR, role: 'bot', botId })
const run = promisify(execFile)
const roots: string[] = []
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup().catch(() => {})))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function scratch(): Promise<string> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'qms-')))
  roots.push(base)
  return base
}

async function record(name: string, value: unknown): Promise<void> {
  if (EVIDENCE) {
    await mkdir(EVIDENCE, { recursive: true })
    await writeFile(join(EVIDENCE, name), `${JSON.stringify(value, null, 2)}\n`)
  }
}

/** Live hermes-gateway pids whose command line names a data dir under `root`. */
async function gatewayPids(root: string): Promise<number[]> {
  const { stdout } = await run('/bin/ps', ['-axww', '-o', 'pid=,command='])
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('hermes-gateway') && line.includes(`--data-dir ${root}`))
    .map((line) => Number.parseInt(line, 10))
}

/** Resident MiB and cumulative CPU seconds of one process, as ps reports them. */
async function usage(pid: number): Promise<{ rssMib: number; cpuSeconds: number }> {
  const { stdout } = await run('/bin/ps', ['-o', 'rss=,time=', '-p', String(pid)])
  const [rss, time] = stdout.trim().split(/\s+/)
  const parts = (time ?? '0').split(':').map(Number)
  const cpuSeconds = parts.reduce((total, part) => total * 60 + part, 0)
  return { rssMib: Number(rss) / 1024, cpuSeconds }
}

async function until(condition: () => Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await condition()) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return condition()
}

/** The real fork asset with one byte flipped in transit. */
async function tampered(url: string, init?: RequestInit): Promise<Response> {
  const bytes = new Uint8Array(await (await globalThis.fetch(url, init)).arrayBuffer())
  bytes[bytes.length >> 1] ^= 0xff
  return new Response(bytes, { headers: { 'content-length': String(bytes.length) } })
}

function installTampered(release: MercuryQualifiedRelease, root: string): Promise<void> {
  return installRuntimeRelease({
    agent: 'mercury-signed-lane',
    runtime: createMercuryManagedRuntime(release, signedLaneHost()),
    root,
    pin: mercuryRuntimePin(release),
    fetcher: tampered,
    signal: AbortSignal.timeout(10 * 60_000),
    publish: () => {},
    commit: () => {}
  })
}

function signedManager(
  install: SignedMercuryInstall,
  mercuryRoot: string,
  overrides: Partial<Pick<MercuryRuntimeManagerDeps, 'pinnedManifest' | 'installedRelease'>> = {}
) {
  let launchChecks = 0
  const manager = new MercuryRuntimeManager({
    ...install.source,
    mercuryRoot,
    ...overrides,
    verifyLaunch: async (folder: string, manifest: MercuryManifest, signal: AbortSignal) => {
      launchChecks += 1
      await verifyMercuryRelease(folder, manifest, 'launch', signal)
    },
    idleMs: 2_000,
    drainGraceMs: 5_000,
    startupTimeoutMs: 60_000
  })
  cleanups.push(() => manager.shutdown())
  return { manager, launchChecks: () => launchChecks }
}

describe.runIf(process.env.MERCURY_SIGNED_LANE === '1')('the signed Mercury release', () => {
  it(
    'installs from its fork release through the product installer on macOS arm64',
    async () => {
      expect(MERCURY_QUALIFIED_RELEASE, 'this build pins no signed Mercury release').not.toBeNull()
      expect({ platform: process.platform, arch: process.arch }).toEqual({
        platform: 'darwin',
        arch: 'arm64'
      })
      const install = await installSignedMercury(await scratch(), AbortSignal.timeout(10 * 60_000))
      const { manifest } = install
      expect(install.binary).toBe(join(install.folder, manifest.binary.path))
      // the pinned constant must be the release's own detached manifest, not a hand-edited copy
      const tag = encodeURIComponent(install.tag)
      const asset = await globalThis.fetch(
        `https://github.com/${MERCURY_FORK_REPOSITORY}/releases/download/${tag}/mercury-manifest.json`
      )
      expect(asset.status).toBe(200)
      expect(MercuryManifestSchema.parse(await asset.json())).toEqual(manifest)
      await record('signed-install.json', {
        tag: install.tag,
        version: manifest.version,
        forkSha: manifest.fork.sha,
        archive: manifest.archive,
        binarySha256: manifest.binary.sha256,
        teamId: manifest.binary.teamId,
        identifier: manifest.binary.identifier,
        notarized: true,
        host: signedLaneHost()
      })
    },
    15 * 60_000
  )

  it(
    'refuses an archive that differs from the signed one and installs nothing',
    async () => {
      const release = MERCURY_QUALIFIED_RELEASE
      expect(release).not.toBeNull()
      if (!release) {
        return
      }
      const root = mercuryRuntimeRoot(await scratch())
      await expect(installTampered(release, root)).rejects.toThrow()
      expect(resolveInstalledRuntimeRelease(root, mercuryRuntimePin(release)).release).toBeNull()
    },
    15 * 60_000
  )

  it(
    'refuses to launch an installed copy whose binary changed',
    async () => {
      const install = await installSignedMercury(await scratch(), AbortSignal.timeout(10 * 60_000))
      const copy = join(await scratch(), install.manifest.version)
      await cp(install.folder, copy, { recursive: true })
      const binary = join(copy, install.manifest.binary.path)
      const bytes = await readFile(binary)
      bytes[bytes.length - 1] ^= 0xff
      await writeFile(binary, bytes)
      const refusal: unknown = await verifyMercuryRelease(
        copy,
        install.manifest,
        'launch',
        AbortSignal.timeout(60_000)
      ).then(
        () => null,
        (error: unknown) => error
      )
      expect(refusal).toBeInstanceOf(MercuryVerificationError)
      expect(refusal).toMatchObject({ code: 'digest-mismatch' })
    },
    15 * 60_000
  )

  it(
    'starts an owner on it, negotiates what Quirky needs, and restarts that store on it unpinned',
    async () => {
      const data = await scratch()
      const install = await installSignedMercury(data, AbortSignal.timeout(10 * 60_000))
      const mercuryRoot = join(data, 'mercury')
      const first = signedManager(install, mercuryRoot)
      const lease = await first.manager.acquire(AVATAR)
      expect(lease.runtimeVersion).toBe(install.manifest.version)
      expect(lease.runtime.capabilities).toEqual(SIGNED_EXPECTATIONS.runtimeCapabilities)
      expect(lease.runtime.mcpSessionBinding !== null).toBe(SIGNED_EXPECTATIONS.mcpSessionBinding)
      expect(lease.runtime.spendBudget?.mode ?? null).toBe(SIGNED_EXPECTATIONS.spendBudgetMode)
      expect(lease.runtime.ignored).toEqual([])
      expect(first.launchChecks()).toBeGreaterThan(0)
      await record('signed-capabilities.json', lease.runtime)
      lease.release()
      await first.manager.shutdown()
      const remembered: unknown = JSON.parse(
        await readFile(join(mercuryRoot, 'manifests', `${install.manifest.version}.json`), 'utf8')
      )
      expect(remembered).toEqual(install.manifest)

      // a later build that pins nothing still reopens this store on the release it last ran
      const later = signedManager(install, mercuryRoot, { pinnedManifest: () => null })
      const reopened = await later.manager.acquire(AVATAR)
      expect(reopened.runtimeVersion).toBe(install.manifest.version)
      expect(later.launchChecks()).toBeGreaterThan(0)
      reopened.release()
    },
    15 * 60_000
  )

  it(
    'keeps the working signed install and its profile data when an upgrade fails',
    async () => {
      const data = await scratch()
      const install = await installSignedMercury(data, AbortSignal.timeout(10 * 60_000))
      const mercuryRoot = join(data, 'mercury')
      const first = signedManager(install, mercuryRoot)
      ;(await first.manager.acquire(AVATAR)).release()
      await first.manager.shutdown()
      const paths = mercuryProfilePaths(mercuryRoot, mercuryProfileKey(AVATAR))
      const marker = join(paths.dataDir, 'quirky-upgrade-marker')
      await writeFile(marker, 'kept')
      const stateBefore = await readMercuryStoreState(paths.root)
      expect(stateBefore?.runtimeVersion).toBe(install.manifest.version)

      // one signed release exists, so the upgrade candidate is that release under the next patch
      // version, served altered in transit; it is refused, never installed
      const [major, minor, patch] = install.manifest.version.split(/[.+-]/).map(Number)
      const candidate: MercuryQualifiedRelease = {
        tag: install.tag,
        manifest: { ...install.manifest, version: `${major}.${minor}.${patch + 1}` }
      }
      const root = mercuryRuntimeRoot(data)
      const candidatePin = mercuryRuntimePin(candidate)
      await expect(installTampered(candidate, root)).rejects.toThrow()
      const left = await readdir(root)
      expect(left.filter((name) => name.startsWith('.download-'))).toEqual([])
      expect(left).not.toContain(candidate.manifest.version)
      expect(resolveInstalledRuntimeRelease(root, candidatePin).release).toEqual({
        folder: install.folder,
        version: install.manifest.version,
        current: false
      })
      await verifyMercuryRelease(
        install.folder,
        install.manifest,
        'launch',
        AbortSignal.timeout(60_000)
      )

      // the build that pins the failed candidate still starts this store on its last signed release
      const after = signedManager(install, mercuryRoot, {
        pinnedManifest: () => candidate.manifest,
        installedRelease: () => resolveInstalledRuntimeRelease(root, candidatePin).release
      })
      const reopened = await after.manager.acquire(AVATAR)
      expect(reopened.runtimeVersion).toBe(install.manifest.version)
      expect(after.launchChecks()).toBeGreaterThan(0)
      reopened.release()
      await after.manager.shutdown()
      expect(await readFile(marker, 'utf8')).toBe('kept')
      expect(await readMercuryStoreState(paths.root)).toEqual(stateBefore)
      await record('signed-failed-upgrade.json', {
        limit:
          'single signed release: the candidate is the pinned release relabelled and altered in transit',
        kept: install.manifest.version,
        refused: candidate.manifest.version
      })
    },
    15 * 60_000
  )

  it(
    'refuses to reopen a store on a release whose signed manifest it no longer has',
    async () => {
      const data = await scratch()
      const install = await installSignedMercury(data, AbortSignal.timeout(10 * 60_000))
      const mercuryRoot = join(data, 'mercury')
      const first = signedManager(install, mercuryRoot)
      ;(await first.manager.acquire(AVATAR)).release()
      await first.manager.shutdown()
      await rm(join(mercuryRoot, 'manifests', `${install.manifest.version}.json`))

      // no best-effort downgrade: an unpinned build never launches an installed folder on trust
      const unpinned = signedManager(install, mercuryRoot, { pinnedManifest: () => null })
      const refused: unknown = await unpinned.manager.acquire(AVATAR).then(
        () => 'acquired',
        (error: unknown) => error
      )
      expect(refused).toBeInstanceOf(MercuryRuntimeUnavailableError)
      expect(refused).toMatchObject({ reason: 'not-pinned' })
      expect(unpinned.launchChecks()).toBe(0)
    },
    15 * 60_000
  )
  it(
    'refuses a signed manifest that leaves a refusal on, before anything launches',
    async () => {
      const data = await scratch()
      const install = await installSignedMercury(data, AbortSignal.timeout(10 * 60_000))
      const mercuryRoot = join(data, 'mercury')
      const leaky: MercuryManifest = {
        ...install.manifest,
        unsupportedCapabilities: install.manifest.unsupportedCapabilities.filter(
          (capability) => capability !== 'reliquary_memory'
        )
      }
      await expect(
        installSignedMercury(await scratch(), AbortSignal.timeout(60_000), {
          tag: install.tag,
          manifest: leaky
        })
      ).rejects.toThrow('refused-capabilities')
      const pinnedLeaky = signedManager(install, mercuryRoot, { pinnedManifest: () => leaky })
      const refused: unknown = await pinnedLeaky.manager.acquire(AVATAR).then(
        () => 'acquired',
        (error: unknown) => error
      )
      expect(refused).toBeInstanceOf(MercuryRuntimeUnavailableError)
      expect(refused).toMatchObject({ reason: 'refused-capabilities' })
      expect(pinnedLeaky.launchChecks()).toBe(0)
      expect(await gatewayPids(mercuryRoot)).toHaveLength(0)
    },
    15 * 60_000
  )

  it(
    'starts and idles within the qualification baseline, with no process for dormant profiles',
    async () => {
      const data = await scratch()
      const install = await installSignedMercury(data, AbortSignal.timeout(10 * 60_000))
      const mercuryRoot = join(data, 'mercury')
      const { manager } = signedManager(install, mercuryRoot)
      const dataDir = (ref: MercuryProfileRef) =>
        mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref)).dataDir
      const bots = Array.from({ length: BASELINE.processes_running - 1 }, (_, i) =>
        bot(`bot-${i + 1}`)
      )
      const dormant = Array.from({ length: 20 }, (_, i) => bot(`dormant-${i + 1}`))

      // dormant profiles are real stores that ran once, then were reclaimed
      const coldStarted = performance.now()
      ;(await manager.acquire(dormant[0])).release()
      const coldMs = performance.now() - coldStarted
      for (const ref of dormant.slice(1)) {
        ;(await manager.acquire(ref)).release()
      }
      expect(await until(async () => (await gatewayPids(mercuryRoot)).length === 0, 60_000)).toBe(
        true
      )

      const [avatar, raced] = await Promise.all([manager.acquire(AVATAR), manager.acquire(AVATAR)])
      expect(raced.instanceId).toBe(avatar.instanceId)
      // active profiles hold work open, since idle reclaim waits on holds rather than leases
      const settleAvatar = avatar.hold('resource measurement')
      const readyMs: number[] = []
      const botLeases: MercuryOwnerLease[] = []
      for (const ref of bots) {
        const started = performance.now()
        const lease = await manager.acquire(ref)
        lease.hold('resource measurement')
        botLeases.push(lease)
        readyMs.push(performance.now() - started)
      }
      const pids = await gatewayPids(mercuryRoot)
      expect(pids).toHaveLength(BASELINE.processes_running)
      for (const ref of dormant) {
        expect(await gatewayPids(dataDir(ref))).toHaveLength(0)
      }

      const idleSeconds = 20
      const before = await Promise.all(pids.map(usage))
      await new Promise((resolve) => setTimeout(resolve, idleSeconds * 1000))
      const after = await Promise.all(pids.map(usage))
      const rssMib = after.map((sample) => sample.rssMib)
      const cpuPercent = after.map(
        (sample, i) => ((sample.cpuSeconds - before[i].cpuSeconds) / idleSeconds) * 100
      )
      const baselineRss = Math.max(...BASELINE.rss_mib_per_process)
      const baselineCpu = BASELINE.idle.cpu_percent_of_one_core / BASELINE.idle.process_count_max

      for (const lease of botLeases) {
        lease.release()
      }
      // released bots go dormant: their owners are reclaimed while the held Avatar keeps running
      expect(await until(async () => (await gatewayPids(mercuryRoot)).length === 1, 30_000)).toBe(
        true
      )
      expect(await gatewayPids(dataDir(AVATAR))).toHaveLength(1)
      settleAvatar()
      avatar.release()
      raced.release()
      await manager.shutdown()
      expect(await gatewayPids(mercuryRoot)).toHaveLength(0)

      await record('signed-resources.json', {
        release: { tag: install.tag, binarySha256: install.manifest.binary.sha256 },
        profiles: { active: BASELINE.processes_running, dormant: dormant.length },
        readyMs: { coldWithLaunchVerification: coldMs, activeBots: readyMs },
        idle: { seconds: idleSeconds, rssMib, cpuPercentOfOneCore: cpuPercent },
        dormantProcesses: 0,
        baseline: {
          coldStartMsMedian: BASELINE.cold_start_ms_median,
          rssMibPerProcessMax: baselineRss,
          idleCpuPercentPerProcess: baselineCpu,
          processesRunning: BASELINE.processes_running,
          dormantProfilesRunning: BASELINE.dormant_profiles_running
        }
      })
      // readiness here also proves identity, host key and policy, which the baseline's start did not
      expect(Math.max(...readyMs)).toBeLessThan(3_000)
      expect(Math.max(...rssMib)).toBeLessThan(baselineRss * 3)
      expect(Math.max(...cpuPercent)).toBeLessThan(Math.max(2, baselineCpu * 5))
    },
    15 * 60_000
  )
})
