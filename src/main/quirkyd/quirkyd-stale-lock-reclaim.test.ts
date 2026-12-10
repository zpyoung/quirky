import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { QUIRKYD_LOCK_FILE_NAME, readQuirkydInstanceLockRecord } from './quirkyd-instance-lock'
import type { QuirkydLockRecord } from './quirkyd-instance-lock'
import { quirkydLockRecoveryPrefix } from './quirkyd-instance-lock-reclaim'
import { ensureDaemonSocketDir, shortDaemonSocketDir } from '../daemon/daemon-socket-endpoint-path'
import {
  probeQuirkydEndpoint,
  reclaimStaleQuirkydInstanceLock,
  type QuirkydStaleLockReclaimHooks
} from './quirkyd-stale-lock-reclaim'

const roots: string[] = []
const servers: Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close()
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

// Why /tmp: a Unix socket path under macOS's long tmpdir exceeds the 104-byte limit.
function makeRoot(): string {
  const root = mkdtempSync('/tmp/quirkyd-reclaim-')
  roots.push(root)
  return root
}

const HOLDER_PID = 15698

/** The issue's record: written on host `box` in boot-1, ten minutes ago, naming no machine id. */
function holderRecord(overrides: Partial<QuirkydLockRecord> = {}): QuirkydLockRecord {
  return {
    pid: HOLDER_PID,
    startedAtMs: 1,
    linuxStartTicks: '77',
    bootId: 'boot-1',
    identity: '1000',
    version: '1.0.0',
    acquiredAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    nonce: 'stale-holder',
    role: 'quirkyd',
    host: 'box',
    ...overrides
  }
}

/** Host `box` after a reboot, with an empty machine id and its home on a network mount. */
function rebootedBox(overrides: QuirkydStaleLockReclaimHooks = {}): QuirkydStaleLockReclaimHooks {
  return {
    hostname: () => 'box',
    bootId: () => 'boot-2',
    machineIdentity: () => null,
    dataRootIsOnLocalDisk: () => false,
    lockHooks: {
      identity: () => '1000',
      machineIdentity: () => null,
      dataRootIsOnLocalDisk: () => false,
      processIsAlive: () => false,
      incarnation: () => ({ linuxStartTicks: '9', bootId: 'boot-2' })
    },
    ...overrides
  }
}

function writeLock(root: string, record: QuirkydLockRecord): string {
  const lockPath = join(root, QUIRKYD_LOCK_FILE_NAME)
  writeFileSync(lockPath, JSON.stringify(record), { mode: 0o600 })
  const writtenAt = new Date(record.acquiredAt)
  utimesSync(lockPath, writtenAt, writtenAt)
  return lockPath
}

// POSIX ownership, modes and Unix sockets; the command only ever applies to Linux hosts.
describe.skipIf(process.platform === 'win32')('reclaimStaleQuirkydInstanceLock (#32177)', () => {
  it('clears a lock from an earlier boot on this host once every check passes and --yes', async () => {
    const root = makeRoot()
    const lockPath = writeLock(root, holderRecord())
    const result = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: true, hintRuntime: null },
      rebootedBox()
    )
    expect(result).toMatchObject({ status: 'reclaimed', exitCode: 0 })
    expect(existsSync(lockPath)).toBe(false)
  })

  it('reclaims under --expect-nonce only the record the dry run showed', async () => {
    const root = makeRoot()
    const lockPath = writeLock(root, holderRecord())
    const changed = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: true, expectNonce: 'approved-earlier', hintRuntime: null },
      rebootedBox()
    )
    expect(changed).toMatchObject({
      status: 'refused',
      message: 'The lock changed after you checked it. Check it again.'
    })
    expect(existsSync(lockPath)).toBe(true)
    const pinned = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: true, expectNonce: 'stale-holder', hintRuntime: null },
      rebootedBox()
    )
    expect(pinned).toMatchObject({ status: 'reclaimed', evidence: { nonce: 'stale-holder' } })
    expect(existsSync(lockPath)).toBe(false)
  })

  it('never reports an empty data root as a recovery', async () => {
    const result = await reclaimStaleQuirkydInstanceLock(
      makeRoot(),
      { yes: true, hintRuntime: null },
      rebootedBox()
    )
    expect(result).toMatchObject({
      status: 'none',
      exitCode: 4,
      message: expect.stringContaining('--data-root')
    })
  })

  it('without --yes, names what it found and warns about other machines, then refuses', async () => {
    const root = makeRoot()
    writeLock(root, holderRecord())
    const result = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: false, hintRuntime: null },
      rebootedBox()
    )
    expect(result).toMatchObject({
      status: 'eligible',
      exitCode: 2,
      evidence: { pid: HOLDER_PID, host: 'box', bootId: 'boot-1', currentBootId: 'boot-2' }
    })
    for (const evidence of [`pid ${HOLDER_PID}`, 'host box', 'boot boot-1', '10 minutes ago']) {
      expect(result.message).toContain(evidence)
    }
    expect(result.message).toContain('nothing answers on this machine')
    expect(result.message).toContain('cannot rule out another machine with the same host name')
    expect(result.message).toContain('no other machine sharing this home runs Quirky')
    expect(readQuirkydInstanceLockRecord(join(root, QUIRKYD_LOCK_FILE_NAME))?.nonce).toBe(
      'stale-holder'
    )
  })

  it('refuses while the holder still answers at its endpoint', async () => {
    const root = makeRoot()
    writeLock(root, holderRecord())
    const server = createServer()
    servers.push(server)
    await new Promise<void>((resolve) =>
      server.listen(join(root, `o-${HOLDER_PID}-rt.sock`), resolve)
    )
    const result = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: true, hintRuntime: null },
      rebootedBox()
    )
    expect(result).toMatchObject({
      status: 'refused',
      exitCode: 1,
      message: expect.stringContaining('Something on this machine answers')
    })
    expect(readQuirkydInstanceLockRecord(join(root, QUIRKYD_LOCK_FILE_NAME))?.nonce).toBe(
      'stale-holder'
    )
  })

  it('refuses while the holder answers at a socket relocated for a long data root', async () => {
    const root = makeRoot()
    writeLock(root, holderRecord())
    const relocatedDir = shortDaemonSocketDir(root, process.getuid!())
    const socketPath = join(relocatedDir, `o-${HOLDER_PID}-rt.sock`)
    ensureDaemonSocketDir(socketPath)
    roots.push(relocatedDir)
    const server = createServer()
    servers.push(server)
    const listening = Promise.withResolvers<void>()
    server.once('error', listening.reject)
    server.listen(socketPath, listening.resolve)
    await listening.promise
    const result = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: true, hintRuntime: null },
      rebootedBox()
    )
    expect(result).toMatchObject({
      status: 'refused',
      message: expect.stringContaining('Something on this machine answers')
    })
    expect(readQuirkydInstanceLockRecord(join(root, QUIRKYD_LOCK_FILE_NAME))?.nonce).toBe(
      'stale-holder'
    )
  })

  it('also clears a reclaimer from the same earlier boot that the reboot cut short', async () => {
    const root = makeRoot()
    const lockPath = writeLock(root, holderRecord())
    const generation = `${quirkydLockRecoveryPrefix(lockPath, readFileSync(lockPath, 'utf8'))}0`
    mkdirSync(generation)
    writeFileSync(
      join(generation, 'owner'),
      JSON.stringify(holderRecord({ pid: 16000, nonce: 'cut-short-reclaimer' }))
    )
    const result = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: true, hintRuntime: null },
      rebootedBox()
    )
    expect(result.exitCode).toBe(0)
    expect(existsSync(lockPath)).toBe(false)
  })

  // Root reads through mode 000, so the case only exists for an ordinary user.
  it.skipIf(process.getuid?.() === 0)(
    'refuses, rather than reporting nothing to do, when the lock cannot be reached',
    async () => {
      const root = makeRoot()
      writeLock(root, holderRecord())
      chmodSync(root, 0o000)
      try {
        const result = await reclaimStaleQuirkydInstanceLock(
          root,
          { yes: true, hintRuntime: null },
          rebootedBox()
        )
        expect(result).toMatchObject({
          exitCode: 1,
          message: expect.stringContaining('cannot be read')
        })
      } finally {
        chmodSync(root, 0o700)
      }
    }
  )

  it('probes an IPv6 WebSocket endpoint by its bare address', async () => {
    const server = createServer()
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '::1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    await expect(probeQuirkydEndpoint(`ws://[::1]:${port}`)).resolves.toBe('answers')
  })

  it('reclaims a holder whose PID was reused after the reboot, but not one it cannot identify', async () => {
    const reused = makeRoot()
    const reusedLock = writeLock(reused, holderRecord())
    const alive = (incarnation: { linuxStartTicks: string; bootId: string } | null) =>
      rebootedBox({
        lockHooks: {
          ...rebootedBox().lockHooks,
          processIsAlive: () => true,
          incarnation: () => incarnation
        }
      })
    // Another process now has that PID: its incarnation names this boot, not the record's.
    const reclaimed = await reclaimStaleQuirkydInstanceLock(
      reused,
      { yes: true, hintRuntime: null },
      alive({ linuxStartTicks: '9', bootId: 'boot-2' })
    )
    expect(reclaimed.status).toBe('reclaimed')
    expect(existsSync(reusedLock)).toBe(false)

    const unreadable = makeRoot()
    writeLock(unreadable, holderRecord())
    const refused = await reclaimStaleQuirkydInstanceLock(
      unreadable,
      { yes: true, hintRuntime: null },
      alive(null)
    )
    expect(refused.status).toBe('refused')
    expect(readQuirkydInstanceLockRecord(join(unreadable, QUIRKYD_LOCK_FILE_NAME))?.nonce).toBe(
      'stale-holder'
    )
  })

  it('never clears a record other than the one it checked', async () => {
    const root = makeRoot()
    const lockPath = writeLock(root, holderRecord())
    // A different holder's record lands after the checks and before the reclaim.
    const swap = async (): Promise<'silent'> => {
      writeLock(root, holderRecord({ nonce: 'newer-holder' }))
      return 'silent'
    }
    writeFileSync(join(root, `o-${HOLDER_PID}-rt.sock`), '')
    const result = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: true, hintRuntime: null },
      rebootedBox({ probeEndpoint: swap })
    )
    expect(result.status).toBe('refused')
    expect(readQuirkydInstanceLockRecord(lockPath)?.nonce).toBe('newer-holder')
    // The refusal names `quirky serve`, never the binary this command happens to run under.
    expect(result.message).not.toContain(process.execPath)
    if (process.platform === 'linux') {
      expect(result.message).toContain(`quirky serve --reclaim-stale-lock --data-root ${root}`)
    }
  })

  it('answers a TCP probe only for a listener, and anything it cannot check as unknown', async () => {
    const server = createServer()
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    await expect(probeQuirkydEndpoint(`ws://127.0.0.1:${port}`)).resolves.toBe('answers')
    await expect(probeQuirkydEndpoint('ws://[::1')).resolves.toBe('unknown')
  })

  it.each([
    ['another host', holderRecord({ host: 'other-box' }), 'not this host'],
    // The same boot is this machine's to judge: a normal start does, by its PID.
    ['the same boot', holderRecord({ bootId: 'boot-2' }), 'judge this lock itself'],
    ['an older quirkyd that recorded no host', holderRecord({ host: undefined }), 'which host'],
    [
      'a lock taken a moment ago',
      holderRecord({ acquiredAt: new Date().toISOString() }),
      'minutes old'
    ]
  ])('refuses a lock from %s', async (_case, record, reason) => {
    const root = makeRoot()
    writeLock(root, record)
    const result = await reclaimStaleQuirkydInstanceLock(
      root,
      { yes: true, hintRuntime: null },
      rebootedBox()
    )
    expect(result).toMatchObject({
      status: 'refused',
      exitCode: 1,
      message: expect.stringContaining(reason)
    })
    expect(readQuirkydInstanceLockRecord(join(root, QUIRKYD_LOCK_FILE_NAME))?.nonce).toBe(
      'stale-holder'
    )
  })
})
