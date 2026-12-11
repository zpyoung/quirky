import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import { z } from 'zod'
import {
  acquireQuirkydInstanceLock,
  QUIRKYD_LOCK_FILE_NAME,
  readQuirkydInstanceLockRecord,
  type QuirkydInstanceLockHooks,
  type QuirkydLockRecord
} from './quirkyd-instance-lock'
import { QuirkydInstanceLockError } from './quirkyd-data-root-privacy'
import { quirkydLockRecoveryPrefix } from './quirkyd-instance-lock-reclaim'

// Runs once, right after the next rename out of the canonical lock path: a contender's turn.
const afterLockRename = vi.hoisted((): { next: (() => void) | null; failNext: boolean } => ({
  next: null,
  failNext: false
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    renameSync: (from: NodeFs.PathLike, to: NodeFs.PathLike) => {
      if (afterLockRename.failNext && String(from).endsWith('quirkyd.lock')) {
        afterLockRename.failNext = false
        throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
      }
      actual.renameSync(from, to)
      const contender = afterLockRename.next
      if (contender && String(from).endsWith('quirkyd.lock')) {
        afterLockRename.next = null
        contender()
      }
    }
  }
})

const roots: string[] = []

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'quirkyd-lock-'))
  roots.push(root)
  return root
}

/** Deterministic identity/liveness so the assertions do not depend on this machine's pids. */
function hooks(overrides: QuirkydInstanceLockHooks = {}): QuirkydInstanceLockHooks {
  return {
    identity: () => 'uid-1000',
    version: () => '1.0.0-test',
    startedAtMs: () => 1_000,
    incarnation: () => null,
    holderIdentity: () => 'matches',
    processIsAlive: () => false,
    machineIdentity: () => 'machine-a',
    dataRootIsOnLocalDisk: () => true,
    ...overrides
  }
}

function persistedRecord(overrides: Partial<QuirkydLockRecord> = {}): QuirkydLockRecord {
  return {
    pid: 424242,
    startedAtMs: 1,
    identity: 'uid-1000',
    version: '1.0.0-test',
    acquiredAt: '2026-01-01T00:00:00.000Z',
    nonce: 'stale',
    ...overrides
  }
}

afterEach(() => {
  afterLockRename.next = null
  afterLockRename.failNext = false
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('acquireQuirkydInstanceLock', () => {
  it('publishes a record naming the holder and removes it on release', () => {
    const root = makeRoot()
    const lock = acquireQuirkydInstanceLock(root, hooks())
    const record = JSON.parse(readFileSync(join(root, QUIRKYD_LOCK_FILE_NAME), 'utf8'))
    expect(record.pid).toBe(process.pid)
    expect(record.identity).toBe('uid-1000')
    expect(record.version).toBe('1.0.0-test')
    lock.release()
    expect(() => readFileSync(join(root, QUIRKYD_LOCK_FILE_NAME), 'utf8')).toThrow()
  })

  it('refuses a second instance while the holder is alive', () => {
    const root = makeRoot()
    acquireQuirkydInstanceLock(root, hooks())
    expect(() => acquireQuirkydInstanceLock(root, hooks({ processIsAlive: () => true }))).toThrow(
      QuirkydInstanceLockError
    )
    expect(() => acquireQuirkydInstanceLock(root, hooks({ processIsAlive: () => true }))).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_held' })
    )
  })

  it('refreshes its lock and republishes it if the path goes missing', () => {
    const root = makeRoot()
    const lock = acquireQuirkydInstanceLock(root, hooks())
    const old = new Date(Date.now() - 600_000)
    utimesSync(lock.path, old, old)
    expect(lock.heartbeat()).toBe('owned')
    expect(statSync(lock.path).mtimeMs).toBeGreaterThan(old.getTime())

    unlinkSync(lock.path)
    expect(lock.heartbeat()).toBe('owned')
    expect(readQuirkydInstanceLockRecord(lock.path)).toEqual(lock.record)
    expect(() => acquireQuirkydInstanceLock(root, hooks({ processIsAlive: () => true }))).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_held' })
    )
    lock.release()
  })

  it('never repaints an unreadable lock or a record owned by another instance', () => {
    const lock = acquireQuirkydInstanceLock(makeRoot(), hooks())
    writeFileSync(lock.path, '{')
    expect(lock.heartbeat()).toBe('unverifiable')
    expect(readFileSync(lock.path, 'utf8')).toBe('{')

    const successor = { ...lock.record, nonce: 'successor' }
    writeFileSync(lock.path, JSON.stringify(successor))
    expect(lock.heartbeat()).toBe('lost')
    lock.release()
    expect(readQuirkydInstanceLockRecord(lock.path)).toEqual(successor)
  })

  it('reclaims the record of a holder that is gone', () => {
    const root = makeRoot()
    writeFileSync(join(root, QUIRKYD_LOCK_FILE_NAME), JSON.stringify(persistedRecord()))
    const lock = acquireQuirkydInstanceLock(root, hooks({ processIsAlive: () => false }))
    expect(JSON.parse(readFileSync(lock.path, 'utf8')).pid).toBe(process.pid)
  })

  it('treats a live pid whose start time does not match as a recycled pid, not a holder', () => {
    const root = makeRoot()
    writeFileSync(join(root, QUIRKYD_LOCK_FILE_NAME), JSON.stringify(persistedRecord()))
    const lock = acquireQuirkydInstanceLock(
      root,
      hooks({ processIsAlive: () => true, holderIdentity: () => 'differs' })
    )
    expect(JSON.parse(readFileSync(lock.path, 'utf8')).pid).toBe(process.pid)
  })

  it('keeps a live holder whose ticks match though its btime-derived start time drifted', () => {
    const root = makeRoot()
    const incarnation = { linuxStartTicks: '1234', bootId: 'boot-a' }
    writeFileSync(
      join(root, QUIRKYD_LOCK_FILE_NAME),
      JSON.stringify(persistedRecord({ startedAtMs: 1_000, ...incarnation }))
    )
    const drifted = {
      processIsAlive: () => true,
      holderIdentity: undefined,
      startedAtMs: () => 158_000,
      incarnation: () => incarnation
    }
    expect(() => acquireQuirkydInstanceLock(root, hooks(drifted))).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_held' })
    )
    const reused = { ...drifted, incarnation: () => ({ ...incarnation, linuxStartTicks: '9' }) }
    expect(acquireQuirkydInstanceLock(root, hooks(reused)).record.nonce).not.toBe('stale')
  })

  // The platform hook also drives data-root privacy, whose POSIX mode check a Windows temp dir fails.
  describe.runIf(process.platform !== 'win32')(
    'an older Linux record whose wall-clock start time disagrees',
    () => {
      const olderRecord = persistedRecord({
        identity: '1000',
        acquiredAt: '2026-01-01T00:00:00.000Z'
      })
      const liveMismatch = (ownerUid: number | null): QuirkydInstanceLockHooks =>
        hooks({
          identity: () => '1000',
          processIsAlive: () => true,
          holderIdentity: undefined,
          startedAtMs: () => 9e9,
          ownerUid: () => ownerUid,
          processName: () => 'postgres',
          platform: 'linux'
        })

      // Same boot or not, btime drift alone can produce this mismatch, so it proves nothing.
      it.each([
        ['the same uid', 1000],
        ['root, which a non-dumpable process also shows as', 0],
        ['an unreadable owner', null]
      ])('stays held when the live PID is owned by %s', (_owner, ownerUid) => {
        const root = makeRoot()
        const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
        writeFileSync(lockPath, JSON.stringify(olderRecord))
        let error: unknown
        try {
          acquireQuirkydInstanceLock(root, liveMismatch(ownerUid))
        } catch (caught) {
          error = caught
        }
        expect(error).toEqual(expect.objectContaining({ code: 'quirkyd_instance_lock_held' }))
        const message = error instanceof Error ? error.message : ''
        expect(message).toContain('pid 424242')
        expect(message).toContain('"postgres"')
        expect(message).toContain('reused the PID')
        expect(message).toContain(`delete ${lockPath}`)
        expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe('stale')
      })

      it('is reclaimed when another non-root uid now owns the PID', () => {
        const root = makeRoot()
        writeFileSync(join(root, QUIRKYD_LOCK_FILE_NAME), JSON.stringify(olderRecord))
        expect(acquireQuirkydInstanceLock(root, liveMismatch(1001)).record.nonce).not.toBe('stale')
      })

      it('says "an unknown program" when the live process name cannot be read', () => {
        const root = makeRoot()
        writeFileSync(join(root, QUIRKYD_LOCK_FILE_NAME), JSON.stringify(olderRecord))
        expect(() =>
          acquireQuirkydInstanceLock(root, { ...liveMismatch(1000), processName: () => null })
        ).toThrow(
          expect.objectContaining({ message: expect.stringContaining('an unknown program') })
        )
      })

      it('keeps the plain refusal for a record that carries a boot id', () => {
        const root = makeRoot()
        writeFileSync(
          join(root, QUIRKYD_LOCK_FILE_NAME),
          JSON.stringify({ ...olderRecord, bootId: 'boot-a' })
        )
        expect(() => acquireQuirkydInstanceLock(root, liveMismatch(1000))).toThrow(
          expect.objectContaining({
            code: 'quirkyd_instance_lock_held',
            message: expect.stringContaining('already owns the data root')
          })
        )
      })
    }
  )

  it('records the incarnation in a lock an older reader still parses', () => {
    const root = makeRoot()
    const incarnation = { linuxStartTicks: '1234', bootId: 'boot-a' }
    const lock = acquireQuirkydInstanceLock(root, hooks({ incarnation: () => incarnation }))
    const written: unknown = JSON.parse(readFileSync(lock.path, 'utf8'))
    expect(written).toMatchObject({ startedAtMs: 1_000, ...incarnation })
    // The shape desktops before this change parse with: unknown keys are dropped, not refused.
    const olderReader = z.object({
      pid: z.number().int().positive(),
      startedAtMs: z.number().finite().nonnegative().nullable(),
      identity: z.string().min(1),
      version: z.string().min(1),
      acquiredAt: z.iso.datetime({ offset: true }),
      nonce: z.string().min(1),
      role: z.enum(['quirkyd', 'desktop']).optional()
    })
    expect(olderReader.parse(written)).toEqual({
      pid: process.pid,
      startedAtMs: 1_000,
      identity: 'uid-1000',
      version: '1.0.0-test',
      acquiredAt: lock.record.acquiredAt,
      nonce: lock.record.nonce,
      role: 'quirkyd'
    })
    lock.release()
  })

  it('reads an older lock without an incarnation, and salvages a malformed one', () => {
    const root = makeRoot()
    writeFileSync(
      join(root, QUIRKYD_LOCK_FILE_NAME),
      JSON.stringify(persistedRecord({ linuxStartTicks: undefined }))
    )
    expect(readQuirkydInstanceLockRecord(join(root, QUIRKYD_LOCK_FILE_NAME))).not.toHaveProperty(
      'linuxStartTicks'
    )
    writeFileSync(
      join(root, QUIRKYD_LOCK_FILE_NAME),
      JSON.stringify({ ...persistedRecord(), linuxStartTicks: 12, bootId: '' })
    )
    expect(readQuirkydInstanceLockRecord(join(root, QUIRKYD_LOCK_FILE_NAME))).toMatchObject({
      nonce: 'stale',
      linuxStartTicks: undefined,
      bootId: undefined
    })
  })

  it('does not displace a successor published between stale inspection and reclaim', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    const successor = persistedRecord({ pid: 777, startedAtMs: 2, nonce: 'successor' })
    writeFileSync(lockPath, JSON.stringify(persistedRecord()))
    let raced = false
    const lockHooks = hooks({
      processIsAlive: () => {
        if (!raced) {
          raced = true
          // Simulate a contender replacing the stale record and publishing its own lock
          // after this process inspected liveness but before it renames the entry.
          const displacedPath = `${lockPath}.displaced`
          renameSync(lockPath, displacedPath)
          writeFileSync(lockPath, JSON.stringify(successor), { flag: 'wx', mode: 0o600 })
        }
        return false
      }
    })

    expect(() => acquireQuirkydInstanceLock(root, lockHooks)).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_held' })
    )
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).nonce).toBe('successor')
  })

  it('never reclaims a lock held by a different identity, even a dead one', () => {
    const root = makeRoot()
    writeFileSync(
      join(root, QUIRKYD_LOCK_FILE_NAME),
      JSON.stringify(persistedRecord({ identity: 'uid-2000', nonce: 'other' }))
    )
    expect(() => acquireQuirkydInstanceLock(root, hooks({ processIsAlive: () => false }))).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_foreign_identity' })
    )
  })

  it('does not delete a record that a later instance already replaced', () => {
    const root = makeRoot()
    const lock = acquireQuirkydInstanceLock(root, hooks())
    // A successor reclaimed the root while this process was wedged.
    writeFileSync(
      lock.path,
      JSON.stringify(persistedRecord({ pid: 777, startedAtMs: 2, nonce: 'successor' }))
    )
    lock.release()
    expect(JSON.parse(readFileSync(lock.path, 'utf8')).nonce).toBe('successor')
  })

  const garbledLocks = [
    ['nothing (a torn write)', ''],
    ['invalid JSON', '{'],
    ['an incomplete record', JSON.stringify({ pid: 424242, identity: 'uid-1000' })],
    ['an invalid pid', JSON.stringify(persistedRecord({ pid: -1 }))],
    ['an invalid start time', JSON.stringify({ ...persistedRecord(), startedAtMs: 'yesterday' })]
  ]

  it.each(garbledLocks)('leaves a lock still being written alone: %s', (_label, contents) => {
    const root = makeRoot()
    writeFileSync(join(root, QUIRKYD_LOCK_FILE_NAME), contents)

    expect(() => acquireQuirkydInstanceLock(root, hooks())).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_held' })
    )
    expect(readFileSync(join(root, QUIRKYD_LOCK_FILE_NAME), 'utf8')).toBe(contents)
  })

  it.each(garbledLocks)('reclaims an abandoned lock containing %s', (_label, contents) => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    writeFileSync(lockPath, contents)
    const longAgo = new Date(Date.now() - 60_000)
    utimesSync(lockPath, longAgo, longAgo)

    const lock = acquireQuirkydInstanceLock(root, hooks())
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).nonce).toBe(lock.record.nonce)
    expect(readdirSync(root).sort()).toEqual([QUIRKYD_LOCK_FILE_NAME])
  })

  it('fails closed when the existing lock is not a regular file', () => {
    const root = makeRoot()
    mkdirSync(join(root, QUIRKYD_LOCK_FILE_NAME))

    expect(() => acquireQuirkydInstanceLock(root, hooks())).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_unreadable' })
    )
  })

  it('fails closed without reading an oversized lock into memory', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    writeFileSync(lockPath, 'x'.repeat(64 * 1024 + 1))

    expect(() => acquireQuirkydInstanceLock(root, hooks())).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_unreadable' })
    )
    expect(statSync(lockPath).size).toBe(64 * 1024 + 1)
  })

  it.runIf(process.platform !== 'win32')(
    'tightens a group/world-accessible data root rather than refusing when it can',
    () => {
      const root = makeRoot()
      chmodSync(root, 0o755)
      acquireQuirkydInstanceLock(root, hooks())
      expect(statSync(root).mode & 0o777).toBe(0o700)
    }
  )

  // Not as root: root owns /tmp, so "a root this process does not own" has no stand-in there.
  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'refuses a data root owned by another uid',
    () => {
      const root = makeRoot()
      // /tmp itself is root-owned and sticky on every supported platform, so it stands in for
      // "a data root this process does not own" without needing privileges to create one.
      expect(() => acquireQuirkydInstanceLock('/tmp', hooks())).toThrow(
        expect.objectContaining({ code: 'quirkyd_data_root_wrong_owner' })
      )
      // And the private root this test made is still acceptable, so the refusal is about
      // ownership rather than a blanket rejection.
      expect(acquireQuirkydInstanceLock(root, hooks()).record.identity).toBe('uid-1000')
    }
  )

  it('leaves the terminal daemon alone: the lock covers only the runtime role', () => {
    const root = makeRoot()
    // The daemon lives here and deliberately outlives the runtime. Releasing the runtime's
    // lock must not touch it, or a restart would stop being non-destructive.
    const daemonDir = join(root, 'daemon')
    mkdirSync(daemonDir, { recursive: true })
    writeFileSync(join(daemonDir, 'daemon-v36.pid'), JSON.stringify({ pid: 99, startedAtMs: 1 }))
    const lock = acquireQuirkydInstanceLock(root, hooks())
    lock.release()
    expect(JSON.parse(readFileSync(join(daemonDir, 'daemon-v36.pid'), 'utf8')).pid).toBe(99)
    // And a fresh instance takes the root back while that daemon record still stands.
    const next = acquireQuirkydInstanceLock(root, hooks())
    expect(next.record.pid).toBe(process.pid)
  })

  it('restricts a Windows data root by ACL, and refuses when the ACL cannot be applied', () => {
    const root = makeRoot()
    const restricted: string[] = []
    const windows = (applied: boolean) =>
      hooks({
        platform: 'win32',
        restrictWindowsDataRoot: (path) => {
          restricted.push(path)
          return applied
        }
      })
    expect(() => acquireQuirkydInstanceLock(root, windows(false))).toThrow(
      expect.objectContaining({ code: 'quirkyd_data_root_shared' })
    )
    // Refused before any record was published.
    expect(() => readFileSync(join(root, QUIRKYD_LOCK_FILE_NAME))).toThrow()
    expect(acquireQuirkydInstanceLock(root, windows(true)).record.pid).toBe(process.pid)
    expect(restricted).toEqual([root, root])
  })

  it.runIf(process.platform === 'win32')(
    'records a real creation time and leaves a really restricted data root on Windows',
    () => {
      const root = makeRoot()
      const lock = acquireQuirkydInstanceLock(root, { identity: () => 'uid-1000' })
      expect(lock.record.startedAtMs).toEqual(expect.any(Number))
      expect(
        Math.abs(lock.record.startedAtMs! - (Date.now() - process.uptime() * 1000))
      ).toBeLessThan(5_000)
      lock.release()
    }
  )

  it('makes the desktop app and quirkyd refuse each other on one profile', () => {
    const root = makeRoot()
    const desktop = acquireQuirkydInstanceLock(root, hooks({ role: 'desktop' }))
    expect(JSON.parse(readFileSync(desktop.path, 'utf8')).role).toBe('desktop')
    expect(() => acquireQuirkydInstanceLock(root, hooks({ processIsAlive: () => true }))).toThrow(
      expect.objectContaining({
        code: 'quirkyd_instance_lock_held',
        message: expect.stringContaining('The Quirky desktop app')
      })
    )
    desktop.release()
    const quirkyd = acquireQuirkydInstanceLock(root, hooks())
    expect(() =>
      acquireQuirkydInstanceLock(root, hooks({ role: 'desktop', processIsAlive: () => true }))
    ).toThrow(
      expect.objectContaining({
        code: 'quirkyd_instance_lock_held',
        message: expect.stringContaining('Another quirkyd')
      })
    )
    quirkyd.release()
  })

  it('lets a desktop reclaim a crashed desktop record whose PID was reused', () => {
    const root = makeRoot()
    writeFileSync(
      join(root, QUIRKYD_LOCK_FILE_NAME),
      JSON.stringify(persistedRecord({ role: 'desktop', startedAtMs: null }))
    )
    // A null start time cannot disprove the reused PID; Electron's own lock already does.
    const lock = acquireQuirkydInstanceLock(
      root,
      hooks({ role: 'desktop', processIsAlive: () => true })
    )
    expect(JSON.parse(readFileSync(lock.path, 'utf8')).nonce).toBe(lock.record.nonce)
    lock.release()
  })

  it('never judges a holder on another machine by a PID this machine issued', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    // Machine B's quirkyd holds a data root on a shared home; its PID does not exist here.
    const remote = persistedRecord({ nonce: 'machine-b', machineIdentity: 'machine-b' })
    writeFileSync(lockPath, JSON.stringify(remote))
    for (const role of ['quirkyd', 'desktop'] as const) {
      expect(() => acquireQuirkydInstanceLock(root, hooks({ role }))).toThrow(
        expect.objectContaining({
          code: 'quirkyd_instance_lock_holder_unverifiable',
          message: expect.stringContaining('from another machine')
        })
      )
    }
    expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe('machine-b')
    expect(readdirSync(root)).toEqual([QUIRKYD_LOCK_FILE_NAME])

    // The same machine's crashed holder is still reclaimed.
    writeFileSync(lockPath, JSON.stringify({ ...remote, machineIdentity: 'machine-a' }))
    const lock = acquireQuirkydInstanceLock(root, hooks())
    expect(readQuirkydInstanceLockRecord(lockPath)).toMatchObject({
      nonce: lock.record.nonce,
      machineIdentity: 'machine-a'
    })
  })

  it('does not claim a shared profile using a cloned ID as proof that the other boot ended', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    const owner = persistedRecord({ machineIdentity: 'machine-a', bootId: 'other-boot' })
    writeFileSync(lockPath, JSON.stringify(owner))
    const newBoot = () => ({ linuxStartTicks: '1', bootId: 'this-boot' })
    expect(() =>
      acquireQuirkydInstanceLock(
        root,
        hooks({
          dataRootIsOnLocalDisk: () => false,
          incarnation: newBoot
        })
      )
    ).toThrow(expect.objectContaining({ code: 'quirkyd_instance_lock_holder_unverifiable' }))
    expect(readQuirkydInstanceLockRecord(lockPath)).toEqual(owner)

    const local = acquireQuirkydInstanceLock(root, hooks({ incarnation: newBoot }))
    expect(local.record.bootId).toBe('this-boot')
    expect(local.record.nonce).not.toBe(owner.nonce)
    local.release()
  })

  it('never lets a confirmed reclaim take a lock another machine id holds', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    writeFileSync(lockPath, JSON.stringify(persistedRecord({ machineIdentity: 'machine-b' })))
    expect(() => acquireQuirkydInstanceLock(root, hooks({ reclaimConfirmed: () => true }))).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_holder_unverifiable' })
    )
    expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe('stale')
  })

  it('reclaims a record naming no machine only when it is provably from this one', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    // An older writer's record, on a data root other machines may share.
    writeFileSync(lockPath, JSON.stringify(persistedRecord({ bootId: 'boot-1' })))
    const shared = { dataRootIsOnLocalDisk: () => false }
    expect(() => acquireQuirkydInstanceLock(root, hooks(shared))).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_holder_unverifiable' })
    )
    expect(() =>
      acquireQuirkydInstanceLock(root, hooks({ ...shared, machineIdentity: () => null }))
    ).toThrow(expect.objectContaining({ code: 'quirkyd_instance_lock_holder_unverifiable' }))
    expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe('stale')

    // The same kernel boot is this machine.
    const sameBoot = hooks({
      ...shared,
      incarnation: () => ({ linuxStartTicks: '1', bootId: 'boot-1' })
    })
    acquireQuirkydInstanceLock(root, sameBoot).release()
    // So is a data root only this machine mounts.
    writeFileSync(lockPath, JSON.stringify(persistedRecord()))
    expect(acquireQuirkydInstanceLock(root, hooks()).record.machineIdentity).toBe('machine-a')
  })

  it('admits one owner when reclaimers of the same stale lock interleave', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    writeFileSync(lockPath, JSON.stringify(persistedRecord()))
    const owners: { record: QuirkydLockRecord }[] = []
    const failures: unknown[] = []
    const attempt = (lockHooks: QuirkydInstanceLockHooks): void => {
      try {
        owners.push(acquireQuirkydInstanceLock(root, lockHooks))
      } catch (error) {
        failures.push(error)
      }
    }
    let raced = false
    // A has read the stale record when B reclaims it and publishes its own; then, the moment
    // anything renames B's live lock away, C tries the momentarily vacant path.
    attempt(
      hooks({
        processIsAlive: () => {
          if (!raced) {
            raced = true
            attempt(hooks())
            afterLockRename.next = () => attempt(hooks())
          }
          return false
        }
      })
    )

    expect(owners).toHaveLength(1)
    expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe(owners[0]?.record.nonce)
    expect(failures).toEqual([expect.objectContaining({ code: 'quirkyd_instance_lock_held' })])
    expect(readdirSync(root)).toEqual([QUIRKYD_LOCK_FILE_NAME])
  })

  it('takes a new recovery generation only once every earlier owner provably exited', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    const stale = JSON.stringify(persistedRecord({ machineIdentity: 'machine-a' }))
    const generation = (n: number): string => `${quirkydLockRecoveryPrefix(lockPath, stale)}${n}`
    const leaveRecovery = (n: number, owner: string | null): void => {
      mkdirSync(generation(n))
      if (owner !== null) {
        writeFileSync(join(generation(n), 'owner'), owner)
      }
    }
    const reclaimer = (overrides: Partial<QuirkydLockRecord>): string =>
      JSON.stringify(persistedRecord({ pid: 5150, nonce: 'reclaimer', ...overrides }))
    const refused = expect.objectContaining({ message: expect.stringContaining('is reclaiming') })
    // Only pid 5150, a reclaimer paused however long ago (stalled NFS, a suspended laptop), runs.
    const paused = hooks({ processIsAlive: (pid) => pid === 5150 })
    const reset = (): void => {
      for (const entry of readdirSync(root)) {
        rmSync(join(root, entry), { recursive: true, force: true })
      }
      writeFileSync(lockPath, stale)
    }

    for (const owner of [
      reclaimer({ machineIdentity: 'machine-a' }),
      // Dead here, but on another machine.
      reclaimer({ pid: 6160, machineIdentity: 'machine-b' }),
      'not a record'
    ]) {
      reset()
      leaveRecovery(0, owner)
      expect(() => acquireQuirkydInstanceLock(root, paused)).toThrow(refused)
      expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe('stale')
      expect(readFileSync(join(generation(0), 'owner'), 'utf8')).toBe(owner)
    }
    // An owner that cannot be read proves nothing either.
    reset()
    mkdirSync(join(generation(0), 'owner'), { recursive: true })
    expect(() => acquireQuirkydInstanceLock(root, paused)).toThrow(refused)
    // Dead here, on a machine this cannot tell apart from this one.
    reset()
    leaveRecovery(0, reclaimer({ pid: 6160 }))
    expect(() =>
      acquireQuirkydInstanceLock(root, hooks({ ...paused, dataRootIsOnLocalDisk: () => false }))
    ).toThrow(refused)

    // An owner that exited on this machine is a crash's; so is a generation a cleanup cut short.
    for (const owner of [reclaimer({ pid: 6160, machineIdentity: 'machine-a' }), null]) {
      reset()
      leaveRecovery(0, owner)
      const lock = acquireQuirkydInstanceLock(root, paused)
      expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe(lock.record.nonce)
      expect(readdirSync(root)).toEqual([QUIRKYD_LOCK_FILE_NAME])
      lock.release()
    }
  })

  it('never reuses a generation a failed recovery let go of', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    const stale = JSON.stringify(persistedRecord({ machineIdentity: 'machine-a' }))
    const generation = (n: number): string => `${quirkydLockRecoveryPrefix(lockPath, stale)}${n}`
    writeFileSync(lockPath, stale)
    // Its rename of the stale lock fails, so the stale record stays in place.
    afterLockRename.failNext = true
    expect(() => acquireQuirkydInstanceLock(root, hooks())).toThrow(
      expect.objectContaining({ code: 'quirkyd_instance_lock_held' })
    )
    expect(readdirSync(generation(0)).sort()).toEqual(['owner', 'released'])

    // The next reclaimer, though this process is still alive, moves to a new generation.
    const lock = acquireQuirkydInstanceLock(
      root,
      hooks({ processIsAlive: (pid) => pid === process.pid })
    )
    expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe(lock.record.nonce)
    expect(readdirSync(root)).toEqual([QUIRKYD_LOCK_FILE_NAME])
  })

  it('never displaces a reclaimer that broke the same dead recovery owner first', () => {
    const root = makeRoot()
    const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
    const stale = JSON.stringify(persistedRecord({ machineIdentity: 'machine-a' }))
    const generation = (n: number): string => `${quirkydLockRecoveryPrefix(lockPath, stale)}${n}`
    writeFileSync(lockPath, stale)
    mkdirSync(generation(0))
    const dead = JSON.stringify(persistedRecord({ pid: 6160, machineIdentity: 'machine-a' }))
    writeFileSync(join(generation(0), 'owner'), dead)
    const live = JSON.stringify(persistedRecord({ pid: 5150, machineIdentity: 'machine-a' }))
    let raced = false
    // B judges generation 0's owner dead at the same moment and takes generation 1 first.
    const racing = hooks({
      processIsAlive: (pid) => {
        if (!raced && pid === 6160) {
          raced = true
          mkdirSync(generation(1))
          writeFileSync(join(generation(1), 'owner'), live)
        }
        return pid === 5150
      }
    })
    const refused = expect.objectContaining({ message: expect.stringContaining('is reclaiming') })
    expect(() => acquireQuirkydInstanceLock(root, racing)).toThrow(refused)
    // And a third starter defers to B, the newest generation's live owner.
    expect(() =>
      acquireQuirkydInstanceLock(root, hooks({ processIsAlive: (pid) => pid === 5150 }))
    ).toThrow(refused)
    expect(readFileSync(join(generation(1), 'owner'), 'utf8')).toBe(live)
    expect(readFileSync(join(generation(0), 'owner'), 'utf8')).toBe(dead)
    expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe('stale')
    expect(readdirSync(root)).toHaveLength(3)
  })

  it.runIf(process.platform !== 'win32')(
    "leaves the desktop profile's permissions as they were",
    () => {
      const root = makeRoot()
      chmodSync(root, 0o755)
      const restricted: string[] = []
      acquireQuirkydInstanceLock(root, hooks({ role: 'desktop' })).release()
      acquireQuirkydInstanceLock(
        root,
        hooks({
          role: 'desktop',
          platform: 'win32',
          restrictWindowsDataRoot: (path) => restricted.push(path) > 0
        })
      ).release()
      expect(restricted).toEqual([])
      expect(statSync(root).mode & 0o777).toBe(0o755)
    }
  )
})
