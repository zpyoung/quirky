import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runProcess } from '@quirky/process-host'
import {
  tryCreateInstallLockCommand,
  tryStealInstallLockCommand
} from './remote-install-lock-commands'
import { contendForPosixInstallLock } from './remote-install-lock.test-fixture'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { decodeRemotePowerShellScript } from '../../ssh/ssh-remote-powershell'
import { getRemoteHostPlatform, type RemoteHostPlatform } from '../../ssh/ssh-remote-platform'

const OWNER = '.quirky-fence-owner'
const successor = { fileName: OWNER, token: 't-relaunch' }
const exitedOwner = { fileName: OWNER, token: 't-exited', quietSeconds: 180 }
const powerShell51 =
  process.platform === 'win32' &&
  (await runProcess({
    program: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', 'exit 0']
  })
    .then((result) => result.code === 0)
    .catch(() => false))

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A lock younger than the stale window, quiet for `quietMinutes`, naming `owner`. */
function lockOwnedBy(owner: string, quietMinutes: number): string {
  const root = mkdtempSync(join(tmpdir(), 'quirky-exited-owner-steal-'))
  roots.push(root)
  const lock = join(root, '.install-lock')
  mkdirSync(lock)
  writeFileSync(join(lock, OWNER), owner)
  const at = new Date(Date.now() - quietMinutes * 60_000)
  utimesSync(lock, at, at)
  return lock
}

async function steal(
  host: RemoteHostPlatform,
  lock: string,
  mutationLock?: string
): Promise<string> {
  const command = tryStealInstallLockCommand(host, lock, 20 * 60, successor, {
    ...exitedOwner,
    mutationLock
  })
  const result =
    host.os === 'win32'
      ? await runProcess({
          program: 'powershell.exe',
          args: ['-NoProfile', '-NonInteractive', '-Command', decodeRemotePowerShellScript(command)]
        })
      : await runProcess({ program: '/bin/sh', args: ['-c', command] })
  return result.stdout.trim()
}

// BUG-23 / Astra 26087: the steal itself checks the exited holder's token and quiet, inside its
// arbitration, on the very lock instance it then moves aside.
describe.each([
  ['POSIX', process.platform !== 'win32', getRemoteHostPlatform('linux-x64')],
  ['Windows PowerShell 5.1', powerShell51, getRemoteHostPlatform('win32-x64')]
] as const)('a %s steal naming an exited holder', (_name, runs, host) => {
  it.runIf(runs)('takes a quiet lock that still names that holder', async () => {
    const lock = lockOwnedBy('t-exited', 10)
    expect(await steal(host, lock)).toBe('EXITED_OWNER_OK')
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-relaunch')
  })

  it.runIf(runs)('keeps a lock another holder now owns, however quiet', async () => {
    const lock = lockOwnedBy('live-successor', 10)
    expect(await steal(host, lock)).toBe('BUSY')
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('live-successor')
  })

  it.runIf(runs)('keeps a lock that is not yet quiet', async () => {
    const lock = lockOwnedBy('t-exited', 1)
    expect(await steal(host, lock)).toBe('BUSY')
  })

  it.runIf(runs)(
    'lets only one concurrent caller take it',
    async () => {
      const lock = lockOwnedBy('t-exited', 10)
      const owners = Array.from({ length: 8 }, (_, index) => ({
        ...successor,
        token: `owner-${index}`
      }))
      const commands = owners.map((owner) =>
        tryStealInstallLockCommand(host, lock, 1200, owner, exitedOwner)
      )
      const outputs =
        host.os !== 'win32'
          ? await contendForPosixInstallLock(lock, commands)
          : await Promise.all(
              commands.map(async (command) =>
                (
                  await runProcess({
                    program: 'powershell.exe',
                    args: [
                      '-NoProfile',
                      '-NonInteractive',
                      '-Command',
                      decodeRemotePowerShellScript(command)
                    ]
                  })
                ).stdout.trim()
              )
            )
      expect(outputs, outputs.join(', ')).toEqual(expect.arrayContaining(['EXITED_OWNER_OK']))
      const winner = outputs.indexOf('EXITED_OWNER_OK')
      expect(outputs.filter((_output, index) => index !== winner)).toEqual(
        Array<string>(7).fill('BUSY')
      )
      expect(readFileSync(join(lock, OWNER), 'utf8')).toBe(owners[winner]?.token)
      expect(readdirSync(join(lock, '..')).filter((name) => name.includes('.tombstone'))).toEqual(
        []
      )
    },
    20_000
  )

  // The fence scope: the steal holds the state-mutation lock across the takeover (Astra 26087 r2).
  it.runIf(runs)(
    'takes a fence only while no state-mutation lock exists, and releases it',
    async () => {
      const lock = lockOwnedBy('t-exited', 10)
      const mutationLock = join(lock, '..', 'quirkyd-state-mutation.lock')
      mkdirSync(mutationLock)
      expect(await steal(host, lock, mutationLock)).toBe('BUSY')
      expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-exited')
      rmSync(mutationLock, { recursive: true })
      expect(await steal(host, lock, mutationLock)).toBe('EXITED_OWNER_OK')
      expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-relaunch')
      expect(existsSync(mutationLock)).toBe(false)
    }
  )
})

const posix = getRemoteHostPlatform(process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64')

async function posixStealWith(lock: string, shellFunctions: string): Promise<string> {
  const command = tryStealInstallLockCommand(posix, lock, 1200, successor, exitedOwner)
  const result = await runProcess({
    program: '/bin/sh',
    args: ['-c', `${shellFunctions} ${command}`]
  })
  expect(result.code, result.stderr).toBe(0)
  return result.stdout.trim()
}

describe.skipIf(process.platform === 'win32')('POSIX recovery publication', () => {
  it('refuses an aged claim whose recorded process cannot be verified', async () => {
    const lock = lockOwnedBy('t-exited', 10)
    const claim = `${lock}.steal.0`
    mkdirSync(claim)
    writeFileSync(join(claim, 'pid'), '4242 \n')
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(claim, old, old)
    const before = statSync(lock)

    expect(
      await posixStealWith(lock, 'kill() { echo "Operation not permitted" >&2; return 1; };')
    ).toBe('BUSY')
    expect(readFileSync(join(claim, 'pid'), 'utf8')).toBe('4242 \n')
    expect(statSync(lock)).toMatchObject({ ino: before.ino, mtimeMs: before.mtimeMs })
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-exited')
  })

  it('refuses a wrong token or a state-mutation holder even after the generic stale window', async () => {
    const lock = lockOwnedBy('not-the-proven-owner', 30)
    const original = statSync(lock)
    expect(await steal(posix, lock)).toBe('BUSY')

    const mutationLock = join(lock, '..', 'quirkyd-state-mutation.lock')
    mkdirSync(mutationLock)
    writeFileSync(join(mutationLock, 'pid'), 'retained')
    const command = tryStealInstallLockCommand(posix, lock, 1200, successor, {
      ...exitedOwner,
      token: null,
      mutationLock
    })
    const output = await runProcess({ program: '/bin/sh', args: ['-c', command] })

    expect(output.stdout.trim()).toBe('BUSY')
    expect(readFileSync(join(mutationLock, 'pid'), 'utf8')).toBe('retained')
    expect(statSync(lock)).toMatchObject({ ino: original.ino, mtimeMs: original.mtimeMs })
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('not-the-proven-owner')
  })

  it('restores the original inode after publication fails and admits no fresh owner in the gap', async () => {
    const lock = lockOwnedBy('t-exited', 10)
    const original = statSync(lock)
    const fresh = quotePosixShell(
      tryCreateInstallLockCommand(posix, lock, {
        ...successor,
        token: 'would-start'
      })
    )
    const freshOutput = quotePosixShell(join(lock, '..', 'fresh-result'))
    const shim = `mv() { case "$2" in */new/.install-lock) /bin/sh -c ${fresh} > ${freshOutput}; return 1;; esac; command mv "$@"; };`

    expect(await posixStealWith(lock, shim)).toBe('BUSY')
    expect(readFileSync(join(lock, '..', 'fresh-result'), 'utf8').trim()).toBe('BUSY')
    expect(statSync(lock)).toMatchObject({ ino: original.ino, mtimeMs: original.mtimeMs })
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-exited')
    expect(readdirSync(join(lock, '..')).some((name) => name.includes('.tombstone'))).toBe(false)
  })

  it('does not publish over a successor that replaced the sampled directory at the move', async () => {
    const lock = lockOwnedBy('t-exited', 10)
    const staged = join(lock, '..', 'successor')
    mkdirSync(staged)
    writeFileSync(join(staged, OWNER), 'live-successor')
    const successorInode = statSync(staged).ino
    const parked = quotePosixShell(join(lock, '..', 'original'))
    const shim = `mv() { if [ "$1" = ${quotePosixShell(lock)} ]; then command mv "$1" ${parked} && command mv ${quotePosixShell(staged)} "$1" || return 1; fi; command mv "$@"; };`

    expect(await posixStealWith(lock, shim)).toBe('BUSY')
    expect(statSync(lock).ino).toBe(successorInode)
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('live-successor')
  })

  it('keeps a successor already at the canonical path when rolling back', async () => {
    const lock = lockOwnedBy('t-exited', 10)
    const staged = join(lock, '..', 'successor')
    mkdirSync(staged)
    writeFileSync(join(staged, OWNER), 'live-successor')
    const successorInode = statSync(staged).ino
    const shim = `mv() { case "$2" in */new/.install-lock) command mv ${quotePosixShell(staged)} ${quotePosixShell(lock)} || return 1;; esac; command mv "$@"; };`

    expect(await posixStealWith(lock, shim)).toBe('BUSY')
    expect(statSync(lock).ino).toBe(successorInode)
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('live-successor')
    expect(readdirSync(lock)).toEqual([OWNER])
    const parked = readdirSync(join(lock, '..')).find((name) =>
      name.startsWith('.install-lock.tombstone.')
    )
    expect(parked && readFileSync(join(lock, '..', parked, '.install-lock', OWNER), 'utf8')).toBe(
      't-exited'
    )
  })
})
