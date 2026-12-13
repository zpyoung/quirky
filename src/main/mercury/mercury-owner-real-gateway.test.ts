// Quirky's owner supervision against a real managed gateway. CI fetches a pinned, qualified
// (unsigned) build with tests/tools/mercury-real-owner/fetch-qualified-gateway.sh, names its pin in
// MERCURY_REAL_GATEWAY_PIN and sets MERCURY_REAL_GATEWAY; everywhere else this file skips. The
// unsigned build never reaches the production installer: the manager here gets a test-only
// manifest and a digest-only verifier.

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MercuryOwnerProcess,
  MercuryOwnerStartError,
  OWNER_TEMP_PREFIX,
  mercuryOwnerArguments,
  mercuryOwnerEnvironment,
  probeProfileOwner
} from './mercury-owner-process'
import {
  mercuryProfileKey,
  mercuryProfilePaths,
  readMercuryStoreState,
  type MercuryProfileRef
} from './mercury-profile-store'
import {
  MercuryRuntimeManager,
  MercuryRuntimeUnavailableError,
  type MercuryRetirementReason
} from './mercury-runtime-manager'
import { missingMercuryRefusals, type MercuryManifest } from './mercury-runtime-release'
import {
  MercuryVerificationError,
  probeMercuryBuildInfo,
  verifyMercurySignature
} from './mercury-runtime-verification'

const BINARY = process.env.MERCURY_REAL_GATEWAY ?? ''
const EVIDENCE = process.env.MERCURY_REAL_GATEWAY_EVIDENCE ?? ''
const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const LAUNCHER = fileURLToPath(
  new URL('./__fixtures__/mercury-owner-launcher.mjs', import.meta.url)
)
const PIN_FILE = join(
  REPO,
  'tests/tools/mercury-real-owner',
  process.env.MERCURY_REAL_GATEWAY_PIN ?? 'qualified-unsigned-gateway.json'
)
const PIN = z
  .object({
    generation: z.string(),
    repository: z.string(),
    forkSha: z.string(),
    archive: z.object({ name: z.string(), sha256: z.string() }),
    binary: z.object({ name: z.string(), sha256: z.string() }),
    // what Quirky must conclude about this build: which refusals it lacks, what readiness offers
    expect: z.object({
      missingRefusals: z.array(z.string()),
      runtimeCapabilities: z.array(z.string()),
      mcpSessionBinding: z.boolean(),
      spendBudgetMode: z.enum(['off', 'hard']).nullable()
    })
  })
  .parse(JSON.parse(readFileSync(PIN_FILE, 'utf8')))
// the build record the fetch script unpacked beside the binary and held to the pin's digest
const BUILD_RECORD = z.object({
  version: z.string(),
  wireContract: z.object({ name: z.string(), version: z.string() }),
  unsupportedCapabilities: z.array(z.string())
})
const BASELINE = z
  .object({
    modes: z.object({
      lazy_per_profile_owners: z.object({
        cold_start_ms_median: z.number(),
        rss_mib_per_process: z.array(z.number()).min(1),
        idle: z.object({ cpu_percent_of_one_core: z.number(), process_count_max: z.number() })
      })
    })
  })
  .parse(
    JSON.parse(
      readFileSync(
        join(REPO, 'tests/tools/mercury-qualification/evidence/scale/results.json'),
        'utf8'
      )
    )
  ).modes.lazy_per_profile_owners
// the owner's own drain bound after its launcher dies, plus slack for a loaded runner
const PARENT_DEATH_BOUND_MS = (15 + 20) * 1000
const run = promisify(execFile)
const roots: string[] = []
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup().catch(() => {})))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it.runIf(process.env.MERCURY_REAL_GATEWAY_REQUIRED === '1')(
  'has the pinned gateway to test when CI requires it',
  () => {
    expect(BINARY).not.toBe('')
  }
)

async function scratch(): Promise<string> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'qmr-')))
  roots.push(base)
  return base
}

async function ownerLaunch(root: string) {
  const launch = {
    binary: BINARY,
    dataDir: join(root, 'data'),
    homeDir: join(root, 'home'),
    tmpDir: join(root, 'tmp'),
    startupTimeoutMs: 60_000
  }
  for (const dir of [launch.dataDir, launch.homeDir, launch.tmpDir]) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
  }
  return launch
}

async function startOwner(root: string): Promise<{ owner: MercuryOwnerProcess; readyMs: number }> {
  const launch = await ownerLaunch(root)
  const started = performance.now()
  const owner = await MercuryOwnerProcess.start(launch)
  cleanups.push(() => owner.terminate())
  return { owner, readyMs: performance.now() - started }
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until(condition: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await condition()) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return condition()
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false
  )
}

/** Owner temp folders under the short root this host uses for deep profiles. */
async function ownerTemps(): Promise<string[]> {
  return (await readdir(tmpdir())).filter((name) => name.startsWith(OWNER_TEMP_PREFIX))
}

/** Resident MiB and cumulative CPU seconds of one process, as ps reports them. */
async function usage(pid: number): Promise<{ rssMib: number; cpuSeconds: number }> {
  const { stdout } = await run('/bin/ps', ['-o', 'rss=,time=', '-p', String(pid)])
  const [rss, time] = stdout.trim().split(/\s+/)
  const parts = (time ?? '0').split(':').map(Number)
  const cpuSeconds = parts.reduce((total, part) => total * 60 + part, 0)
  return { rssMib: Number(rss) / 1024, cpuSeconds }
}

async function record(name: string, value: unknown): Promise<void> {
  if (EVIDENCE) {
    await mkdir(EVIDENCE, { recursive: true })
    await writeFile(join(EVIDENCE, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`)
  }
}

async function buildRecord(): Promise<z.infer<typeof BUILD_RECORD>> {
  return BUILD_RECORD.parse(
    JSON.parse(await readFile(join(dirname(BINARY), 'mercury-build.json'), 'utf8'))
  )
}

/** Stands in for the signed manifest. This build pins no release, so production never sees it. */
async function testManifest(): Promise<MercuryManifest> {
  const record = await buildRecord()
  const binarySize = (await stat(BINARY)).size
  return {
    schemaVersion: 1,
    kind: 'quirky-mercury-runtime',
    version: record.version,
    target: 'aarch64-apple-darwin',
    fork: { repository: PIN.repository, sha: PIN.forkSha },
    wireContract: record.wireContract,
    runtimeAuthorization: {
      contract: 'execution-policy-v1',
      required: true,
      supportedVersions: [1]
    },
    unsupportedCapabilities: record.unsupportedCapabilities,
    minimumQuirkyBuild: '2026.1212.0',
    profileSchema: { min: 1, max: 1 },
    archive: { name: PIN.archive.name, sha256: PIN.archive.sha256, size: 1 },
    binary: {
      path: PIN.binary.name,
      sha256: PIN.binary.sha256,
      size: binarySize,
      identifier: 'unsigned-ci-only',
      teamId: 'UNSIGNED00',
      hardenedRuntime: true
    },
    files: [{ path: PIN.binary.name, sha256: PIN.binary.sha256, size: binarySize }]
  }
}

describe.skipIf(BINARY === '')(`Mercury owner on the real ${PIN.generation} gateway`, () => {
  it("passes the installer's policy probe but not its signature check, as an unsigned build must", async () => {
    const manifest = await testManifest()
    expect(missingMercuryRefusals(manifest.unsupportedCapabilities)).toEqual(
      PIN.expect.missingRefusals
    )
    await probeMercuryBuildInfo(BINARY, manifest, await scratch(), AbortSignal.timeout(60_000))
    const refusal = await verifyMercurySignature(
      BINARY,
      manifest,
      'launch',
      AbortSignal.timeout(60_000)
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(refusal instanceof MercuryVerificationError ? refusal.code : refusal).toMatch(
      /^(signature-invalid|untrusted-signature)$/
    )
  }, 120_000)

  it('is ready only once its identity, host key and enforced policy are proven', async () => {
    const root = await scratch()
    const { owner } = await startOwner(root)
    expect(owner.identity.profileId).toBe(join(root, 'data'))
    expect(owner.identity.websocketUrl).toMatch(/^ws:\/\/127\.0\.0\.1:[0-9]+\/api\/ws$/)
    const { runtime } = owner.identity
    await record('capabilities', {
      generation: PIN.generation,
      forkSha: PIN.forkSha,
      refused: (await buildRecord()).unsupportedCapabilities,
      runtime
    })
    expect(runtime.capabilities).toEqual(PIN.expect.runtimeCapabilities)
    expect(runtime.ignored).toEqual([])
    expect(runtime.mcpSessionBinding !== null).toBe(PIN.expect.mcpSessionBinding)
    expect(runtime.spendBudget?.mode ?? null).toBe(PIN.expect.spendBudgetMode)
    const first = await owner.mintSessionTicket()
    const second = await owner.mintSessionTicket()
    expect(first.instanceId).toBe(owner.identity.instanceId)
    expect(second.ticket).not.toBe(first.ticket)
    expect(await probeProfileOwner(join(root, 'data'))).toBe('in-use')

    expect(await owner.drain(5_000)).toBe('drained')
    expect(owner.running).toBe(false)
    expect(await probeProfileOwner(join(root, 'data'))).toBe('none')
  }, 120_000)

  it('serves deep profiles from separate private temp folders it removes after exit', async () => {
    const deep = async (): Promise<string> => {
      const root = join(await scratch(), 'nested-profile-'.repeat(6))
      await mkdir(root, { recursive: true })
      return root
    }
    const [a, b] = [await deep(), await deep()]
    expect(join(a, 'data', 'gateway.sock').length).toBeGreaterThan(104)
    const owners = await Promise.all([startOwner(a), startOwner(b)])
    const temps = await Promise.all(
      [a, b].map(async (root) => {
        const target = (await readFile(join(root, 'data', 'gateway.sock.path'), 'utf8')).trim()
        // <owner temp>/hermes-gw-XXXXXX/control.sock
        return dirname(dirname(target))
      })
    )
    expect(new Set(temps).size).toBe(2)
    for (const temp of temps) {
      expect(basename(temp).startsWith(OWNER_TEMP_PREFIX)).toBe(true)
      expect((await stat(temp)).mode & 0o077).toBe(0)
    }
    for (const { owner } of owners) {
      await owner.mintSessionTicket()
      expect(await owner.drain(5_000)).toBe('drained')
    }
    for (const temp of temps) {
      expect(await until(async () => !(await exists(temp)), 5_000)).toBe(true)
    }

    const before = await ownerTemps()
    const refused = await MercuryOwnerProcess.start({
      ...(await ownerLaunch(await deep())),
      startupTimeoutMs: 1
    }).then(
      async (owner) => {
        await owner.terminate()
        return 'started'
      },
      (error: unknown) => (error instanceof MercuryOwnerStartError ? error.failure : String(error))
    )
    expect(refused).toBe('timeout')
    expect(
      await until(async () => (await ownerTemps()).every((name) => before.includes(name)), 15_000)
    ).toBe(true)
  }, 120_000)

  it('exits by itself within its drain bound when the launching process dies', async () => {
    const launch = await ownerLaunch(await scratch())
    const launcher = spawn(
      process.execPath,
      [
        LAUNCHER,
        JSON.stringify({
          binary: BINARY,
          args: mercuryOwnerArguments(launch.dataDir),
          env: mercuryOwnerEnvironment(launch),
          cwd: launch.homeDir
        })
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    cleanups.push(async () => {
      launcher.kill('SIGKILL')
    })
    const announced = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('owner never started')), 60_000)
      createInterface({ input: launcher.stdout }).once('line', (line) => {
        clearTimeout(timer)
        resolve(JSON.parse(line))
      })
    })
    const { pid } = z.object({ pid: z.number().int().positive() }).parse(announced)
    cleanups.push(async () => {
      if (alive(pid)) {
        process.kill(pid, 'SIGKILL')
      }
    })
    expect(alive(pid)).toBe(true)

    const killedAt = Date.now()
    launcher.kill('SIGKILL')
    expect(await until(() => !alive(pid), PARENT_DEATH_BOUND_MS)).toBe(true)
    await record('parent-death', {
      ownerExitMs: Date.now() - killedAt,
      boundMs: PARENT_DEATH_BOUND_MS
    })
  }, 120_000)

  it('keeps one lazy owner per identity, reclaims idle ones and bounds crash restarts', async () => {
    const base = await scratch()
    const mercuryRoot = join(base, 'mercury')
    const manifest = await testManifest()
    const { version } = manifest
    const releaseFolder = join(base, 'releases', version)
    await mkdir(releaseFolder, { recursive: true })
    await copyFile(BINARY, join(releaseFolder, PIN.binary.name))
    const manager = new MercuryRuntimeManager({
      mercuryRoot,
      host: { platform: 'darwin', arch: 'arm64', quirkyVersion: '2026.1213.0' },
      pinnedManifest: () => manifest,
      installedRelease: () => ({ folder: releaseFolder, version, current: true }),
      releaseFolder: (version) => join(base, 'releases', version),
      verifyLaunch: async (folder, pinned) => {
        const bytes = await readFile(join(folder, pinned.binary.path))
        if (createHash('sha256').update(bytes).digest('hex') !== pinned.binary.sha256) {
          throw new Error('binary does not match the pinned digest')
        }
      },
      idleMs: 2_000,
      drainGraceMs: 5_000,
      startupTimeoutMs: 60_000
    })
    cleanups.push(() => manager.shutdown())
    const avatar: MercuryProfileRef = {
      executionHostId: 'local',
      quirkyProfileId: 'p1',
      role: 'avatar'
    }
    const bot = (botId: string): MercuryProfileRef => ({ ...avatar, role: 'bot', botId })
    const dataDir = (ref: MercuryProfileRef) =>
      mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref)).dataDir

    const [one, two] = await Promise.all([manager.acquire(avatar), manager.acquire(avatar)])
    expect(two.instanceId).toBe(one.instanceId)
    expect(await gatewayPids(mercuryRoot)).toHaveLength(1)
    // dormant bots: known identities that nothing acquired get no process
    for (const id of ['bot-a', 'bot-b', 'bot-c']) {
      expect(await gatewayPids(dataDir(bot(id)))).toHaveLength(0)
    }

    const view = await manager.acquire(bot('bot-a'))
    const work = await manager.acquire(bot('bot-a'))
    expect(view.instanceId).not.toBe(one.instanceId)
    expect(await gatewayPids(mercuryRoot)).toHaveLength(2)
    const settle = work.hold('turn')
    view.release()
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    // closing the view leaves the held turn's owner running past the idle timeout
    expect(await gatewayPids(dataDir(bot('bot-a')))).toHaveLength(1)
    settle()
    expect(
      await until(async () => (await gatewayPids(dataDir(bot('bot-a')))).length === 0, 30_000)
    ).toBe(true)

    // each crash pins a held lease first, so idle reclaim can't stop the owner before the kill
    const crashOnce = async (): Promise<string> => {
      const lease = await manager.acquire(avatar)
      lease.hold('crash test')
      const retired: MercuryRetirementReason[] = []
      lease.onRetired(({ reason }) => retired.push(reason))
      const [pid] = await gatewayPids(dataDir(avatar))
      expect(pid).toBeGreaterThan(0)
      process.kill(pid, 'SIGKILL')
      expect(await until(() => !alive(pid), 10_000)).toBe(true)
      expect(await until(() => retired.length > 0, 5_000)).toBe(true)
      expect(retired).toEqual(['crashed'])
      return lease.instanceId
    }
    const firstCrash = await crashOnce()
    const secondCrash = await crashOnce()
    expect(secondCrash).not.toBe(firstCrash)
    const avatarRoot = mercuryProfilePaths(mercuryRoot, mercuryProfileKey(avatar)).root
    expect((await readMercuryStoreState(avatarRoot))?.runtimeVersion).toBe(version)
    await crashOnce()
    const refused = await manager.acquire(avatar).then(
      () => 'acquired',
      (error: unknown) =>
        error instanceof MercuryRuntimeUnavailableError ? error.reason : String(error)
    )
    expect(refused).toBe('crash-loop')
    expect(await gatewayPids(mercuryRoot)).toHaveLength(0)

    manager.clearFaults()
    await manager.acquire(avatar)
    await manager.acquire(bot('bot-b'))
    expect(await gatewayPids(mercuryRoot)).toHaveLength(2)
    await manager.shutdown()
    expect(await gatewayPids(mercuryRoot)).toHaveLength(0)
  }, 240_000)

  it('starts and idles within the qualification baseline', async () => {
    const cold = await startOwner(await scratch())
    await cold.owner.drain(5_000)
    const warm = await startOwner(await scratch())
    const pid = warm.owner.pid ?? 0
    const before = await usage(pid)
    const idleSeconds = 20
    await new Promise((resolve) => setTimeout(resolve, idleSeconds * 1000))
    const after = await usage(pid)
    const idleCpuPercent = ((after.cpuSeconds - before.cpuSeconds) / idleSeconds) * 100
    const baselineRss = Math.max(...BASELINE.rss_mib_per_process)
    const baselineCpu = BASELINE.idle.cpu_percent_of_one_core / BASELINE.idle.process_count_max
    const result = {
      artifact: {
        generation: PIN.generation,
        forkSha: PIN.forkSha,
        binarySha256: PIN.binary.sha256
      },
      readyMs: { cold: cold.readyMs, warm: warm.readyMs },
      idle: { seconds: idleSeconds, rssMib: after.rssMib, cpuPercentOfOneCore: idleCpuPercent },
      baseline: {
        coldStartMsMedian: BASELINE.cold_start_ms_median,
        rssMibPerProcessMax: baselineRss,
        idleCpuPercentPerProcess: baselineCpu
      }
    }
    await record('resources', result)
    // readiness here also proves identity, host key and policy, which the baseline's start did not
    expect(warm.readyMs).toBeLessThan(3_000)
    expect(after.rssMib).toBeLessThan(baselineRss * 3)
    expect(idleCpuPercent).toBeLessThan(Math.max(2, baselineCpu * 5))
    expect(await warm.owner.drain(5_000)).toBe('drained')
  }, 120_000)
})
