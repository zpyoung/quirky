import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { QUIRKYD_LOCK_FILE_NAME } from './quirkyd-instance-lock'
import {
  liveLocalQuirkydServeVersion,
  pruneDesktopQuirkydArtifactCache,
  pruneQuirkydArtifactCache
} from './quirkyd-artifact-cache-retention'
import { liveDaemonQuirkydSlots, type QuirkydSlotPeerJudge } from './quirkyd-daemon-slot-pins'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function cacheRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'quirkyd-artifact-cache-'))
  roots.push(root)
  return root
}

/** A real slot version name; `n` distinguishes builds. */
function version(n: number): string {
  return `0.1.0+${n.toString(16).padStart(12, '0')}`
}

/** A slot dir last used `ageMinutes` ago. */
function slot(root: string, target: string, name: string, ageMinutes: number): string {
  const path = join(root, target, name)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'quirkyd.js'), '')
  const at = new Date(Date.now() - ageMinutes * 60_000)
  utimesSync(path, at, at)
  return path
}

describe('quirkyd artifact cache retention', () => {
  it('keeps the three most recently used slots per target and evicts older ones', async () => {
    const root = cacheRoot()
    const kept = [1, 2, 3].map((age) => slot(root, 'linux-x64-glibc', version(age), age))
    const evicted = [4, 5].map((age) => slot(root, 'linux-x64-glibc', version(age), age))
    const otherTarget = slot(root, 'darwin-arm64', version(9), 9)

    expect((await pruneQuirkydArtifactCache(root)).sort()).toEqual(evicted.sort())
    for (const path of [...kept, otherTarget]) {
      expect(existsSync(path)).toBe(true)
    }
    for (const path of evicted) {
      expect(existsSync(path)).toBe(false)
    }
  })

  it('evicts only version slots, never the shared node runtime or other siblings', async () => {
    const root = cacheRoot()
    const target = 'linux-x64-glibc'
    const nodeBinary = join(root, target, 'runtimes', 'node-abc123', 'bin', 'node')
    mkdirSync(join(root, target, 'runtimes', 'node-abc123', 'bin'), { recursive: true })
    writeFileSync(nodeBinary, '')
    // The shared runtime is older than every slot, which is exactly when it was evicted.
    slot(root, target, 'runtimes', 24 * 60)
    const sibling = slot(root, target, 'future-shared-cache', 24 * 60)
    const kept = [1, 2, 3].map((age) => slot(root, target, version(age), age))
    const evicted = [4, 5].map((age) => slot(root, target, version(age), age))

    const removed = await pruneQuirkydArtifactCache(root)

    expect(removed.sort()).toEqual(evicted.sort())
    expect(existsSync(nodeBinary)).toBe(true)
    for (const path of [...kept, sibling]) {
      expect(existsSync(path)).toBe(true)
    }
  })

  it('keeps an in-use version (even a repair copy) plus the two most recent others', async () => {
    const root = cacheRoot()
    const recent = [1, 2].map((age) => slot(root, 'linux-x64-glibc', version(age), age))
    const third = slot(root, 'linux-x64-glibc', version(3), 3)
    const inUse = slot(root, 'linux-x64-glibc', `${version(50)}.repair-1`, 50)
    const staging = slot(root, 'linux-x64-glibc', '.staging-1-abc', 60)

    expect(
      await pruneQuirkydArtifactCache(root, { inUseVersions: new Set([version(50)]) })
    ).toEqual([third])
    for (const path of [...recent, inUse, staging]) {
      expect(existsSync(path)).toBe(true)
    }
  })

  it('leaves the runtime archive cache and a missing root alone', async () => {
    const root = cacheRoot()
    const archives = join(root, 'node', 'archives')
    mkdirSync(archives, { recursive: true })
    for (const age of [1, 2, 3, 4]) {
      slot(root, 'node', `archive-${age}`, age)
    }
    expect(await pruneQuirkydArtifactCache(root)).toEqual([])
    expect(await pruneQuirkydArtifactCache(join(root, 'missing'))).toEqual([])
  })

  it('names the slot a live local quirkyd serve runs from, and nothing for the desktop', () => {
    const userData = cacheRoot()
    const lock = (role: string) =>
      writeFileSync(
        join(userData, QUIRKYD_LOCK_FILE_NAME),
        JSON.stringify({
          pid: process.pid,
          startedAtMs: null,
          nonce: 'nonce',
          identity: 'uid',
          version: '0.1.0+abc',
          acquiredAt: new Date().toISOString(),
          role
        })
      )
    lock('quirkyd')
    expect(liveLocalQuirkydServeVersion(userData)).toBe('0.1.0+abc')
    expect(liveLocalQuirkydServeVersion(userData, () => false)).toBeNull()
    lock('desktop')
    expect(liveLocalQuirkydServeVersion(userData)).toBeNull()
  })

  it('keeps both the selected slot and the one a running quirkyd serve still uses', async () => {
    const userData = cacheRoot()
    const root = join(userData, 'quirkyd-artifacts')
    const running = slot(root, 'linux-x64-glibc', version(90), 90)
    const selected = slot(root, 'linux-x64-glibc', version(0), 1)
    const others = [2, 3, 4].map((age) => slot(root, 'linux-x64-glibc', version(age), age))
    writeFileSync(
      join(userData, QUIRKYD_LOCK_FILE_NAME),
      JSON.stringify({
        pid: process.pid,
        startedAtMs: null,
        nonce: 'nonce',
        identity: 'uid',
        version: version(90),
        acquiredAt: new Date().toISOString(),
        role: 'quirkyd'
      })
    )
    expect(await pruneDesktopQuirkydArtifactCache(userData, [version(0)])).toEqual([others[2]])
    expect(existsSync(running)).toBe(true)
    expect(existsSync(selected)).toBe(true)
  })

  it('keeps the slot a surviving terminal daemon runs from after quirkyd exits', async () => {
    const userData = cacheRoot()
    const root = join(userData, 'quirkyd-artifacts')
    const daemonSlot = slot(root, 'linux-x64-glibc', version(90), 90)
    const others = [1, 2, 3, 4].map((age) => slot(root, 'linux-x64-glibc', version(age), age))
    mkdirSync(join(userData, 'daemon'))
    writeFileSync(
      join(userData, 'daemon', 'daemon-v30.pid'),
      JSON.stringify({ pid: process.pid, entryPath: join(daemonSlot, 'out', 'daemon-entry.js') })
    )
    expect((await pruneDesktopQuirkydArtifactCache(userData)).sort()).toEqual(
      [others[2], others[3]].sort()
    )
    expect(existsSync(daemonSlot)).toBe(true)
  })

  it('evicts nothing while a daemon record cannot be read', async () => {
    const userData = cacheRoot()
    const root = join(userData, 'quirkyd-artifacts')
    for (const age of [1, 2, 3, 4, 5]) {
      slot(root, 'linux-x64-glibc', version(age), age)
    }
    mkdirSync(join(userData, 'daemon'))
    writeFileSync(join(userData, 'daemon', 'daemon-v30.pid'), '')
    expect(await pruneDesktopQuirkydArtifactCache(userData)).toEqual([])
  })

  describe('a peer record from another machine or boot (a shared home)', () => {
    const here: QuirkydSlotPeerJudge = {
      self: { machineIdentity: 'machine-a', bootId: 'boot-a' },
      dataRootIsOnLocalDisk: () => true
    }
    const dead = () => false
    const lock = (userData: string, fields: Record<string, unknown>) =>
      writeFileSync(
        join(userData, QUIRKYD_LOCK_FILE_NAME),
        JSON.stringify({
          pid: 4242,
          startedAtMs: null,
          nonce: 'nonce',
          identity: 'uid',
          version: '0.1.0+peer',
          acquiredAt: new Date().toISOString(),
          role: 'quirkyd',
          ...fields
        })
      )

    it('keeps the slot of a serve whose lock names another machine, though its PID is dead here', () => {
      const userData = cacheRoot()
      lock(userData, { machineIdentity: 'machine-b', bootId: 'boot-b' })
      expect(liveLocalQuirkydServeVersion(userData, dead, here)).toBe('0.1.0+peer')
    })

    it('keeps the slot of a serve on the same machine id but another boot', () => {
      const userData = cacheRoot()
      lock(userData, { machineIdentity: 'machine-a', bootId: 'boot-b' })
      expect(liveLocalQuirkydServeVersion(userData, dead, here)).toBe('0.1.0+peer')
    })

    it('keeps the slot of a lock naming no machine on a data root other machines can reach', () => {
      const userData = cacheRoot()
      lock(userData, {})
      expect(
        liveLocalQuirkydServeVersion(userData, dead, {
          ...here,
          dataRootIsOnLocalDisk: () => false
        })
      ).toBe('0.1.0+peer')
      expect(liveLocalQuirkydServeVersion(userData, dead, here)).toBeNull()
    })

    it('still frees the slot of a dead serve on this machine and boot', () => {
      const userData = cacheRoot()
      lock(userData, { machineIdentity: 'machine-a', bootId: 'boot-a' })
      expect(liveLocalQuirkydServeVersion(userData, dead, here)).toBeNull()
      expect(liveLocalQuirkydServeVersion(userData, () => true, here)).toBe('0.1.0+peer')
    })

    it("keeps a daemon's slot when its record names another boot or a network home", () => {
      const userData = cacheRoot()
      const root = join(userData, 'quirkyd-artifacts')
      const daemonSlot = slot(root, 'linux-x64-glibc', version(90), 90)
      mkdirSync(join(userData, 'daemon'))
      const record = (bootId?: string) =>
        writeFileSync(
          join(userData, 'daemon', 'daemon-v30.pid'),
          JSON.stringify({
            pid: 4242,
            entryPath: join(daemonSlot, 'out', 'daemon-entry.js'),
            ...(bootId ? { bootId } : {})
          })
        )
      record('boot-b')
      expect(liveDaemonQuirkydSlots(userData, root, dead, here)).toEqual([version(90)])
      record()
      expect(
        liveDaemonQuirkydSlots(userData, root, dead, {
          ...here,
          dataRootIsOnLocalDisk: () => false
        })
      ).toEqual([version(90)])
      record('boot-a')
      expect(liveDaemonQuirkydSlots(userData, root, dead, here)).toEqual([])
    })
  })
})
