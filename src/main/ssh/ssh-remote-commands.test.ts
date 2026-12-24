import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  statSync,
  utimesSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  lockAgeSecondsCommand,
  tryCreateInstallLockCommand,
  tryStealInstallLockCommand
} from '../managed-server/install/remote-install-lock-commands'
import {
  listRemoteInstallBaseDirsCommand,
  MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES,
  moveRemoteTreeCommand,
  probeRemoteInstallCompleteCommand,
  readRemoteHomeCommand,
  removeRemoteTreeCommand
} from './ssh-remote-commands'
import {
  QUIRKYD_INSTALL_MODEL,
  RELAY_INSTALL_MODEL
} from '../managed-server/install/remote-install-model'
import { getRemoteHostPlatform } from './ssh-remote-platform'
import {
  createRelayGcListingFixture,
  readUncappedRelayGcPaths,
  runCappedRelayGcShellCommand,
  SSH_EXEC_OUTPUT_CAP_CHARS
} from '../managed-server/install/remote-install-gc-listing.test-fixture'

const posix = getRemoteHostPlatform('linux-x64')
const nativePosix = getRemoteHostPlatform(
  process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64'
)

const listRelayBaseDirsCommand = (baseDir: string): string =>
  listRemoteInstallBaseDirsCommand(baseDir, RELAY_INSTALL_MODEL)

function probeQuirkydInstalledCommand(host: typeof posix, dir: string): string {
  return probeRemoteInstallCompleteCommand(dir, [
    ...QUIRKYD_INSTALL_MODEL.requiredArtifacts(host),
    QUIRKYD_INSTALL_MODEL.installCompleteFilename
  ])
}

function runShellCommand(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], {
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout)
        return
      }
      reject(new Error(`shell exited ${code}: ${stderr}`))
    })
  })
}

describe('ssh remote command builders', () => {
  it('keeps POSIX deploy commands POSIX-native', () => {
    expect(readRemoteHomeCommand()).toBe('echo $HOME')
    expect(removeRemoteTreeCommand('/home/me/.quirky-remote/x')).toContain('rm -rf')
    const probe = probeQuirkydInstalledCommand(posix, '/home/me/quirkyd')
    expect(probe).toContain("cd '/home/me/quirkyd'")
    expect(probe).toContain(QUIRKYD_INSTALL_MODEL.installCompleteFilename)
  })

  it('requires every declared artifact before calling an install complete', () => {
    const posixProbe = probeQuirkydInstalledCommand(posix, '/home/me/quirkyd')
    for (const filename of QUIRKYD_INSTALL_MODEL.requiredArtifacts(posix)) {
      expect(posixProbe, `POSIX probe ignores ${filename}`).toContain(filename)
    }
    expect(posixProbe).toContain(QUIRKYD_INSTALL_MODEL.installCompleteFilename)
  })

  // Stage a complete install, then remove one artifact: the probe must flip.
  function stageQuirkydInstall(host: typeof posix): { dir: string; artifact: string } {
    const dir = mkdtempSync(join(tmpdir(), 'quirky-install-probe-'))
    const artifacts = QUIRKYD_INSTALL_MODEL.requiredArtifacts(host)
    for (const filename of artifacts) {
      mkdirSync(dirname(join(dir, filename)), { recursive: true })
      writeFileSync(join(dir, filename), '')
    }
    writeFileSync(join(dir, QUIRKYD_INSTALL_MODEL.installCompleteFilename), '')
    return { dir, artifact: artifacts.at(-1)! }
  }

  it('answers a POSIX install complete only with every artifact present, in its own dir', async () => {
    const { dir, artifact } = stageQuirkydInstall(nativePosix)
    try {
      const run = async (installDir: string): Promise<string> =>
        (await runShellCommand(probeQuirkydInstalledCommand(nativePosix, installDir))).trim()
      expect(await run(dir)).toBe('OK')
      // The relative test must not resolve against the caller's working directory.
      expect(await run(join(dir, 'missing slot'))).toBe('MISSING')
      rmSync(join(dir, artifact))
      expect(await run(dir)).toBe('MISSING')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writes a holder token inside the lock in the same command that creates it', () => {
    const owner = { fileName: '.quirky-wake-owner', token: 'tok-1' }
    const posixLock = tryCreateInstallLockCommand(
      posix,
      '/home/u/.quirky-remote/t/.install-lock',
      owner
    )
    expect(posixLock).toMatch(
      /^if mkdir .*; then .*printf %s 'tok-1' > '\/home\/u\/\.quirky-remote\/t\/\.install-lock\/\.quirky-wake-owner'; echo OK;/u
    )
    expect(tryCreateInstallLockCommand(posix, '/l')).not.toContain('quirky-wake-owner')
  })

  it('writes the new holder token when a stale lock is taken over', () => {
    const owner = { fileName: '.quirky-fence-owner', token: 'gen-2' }
    expect(tryStealInstallLockCommand(posix, '/home/u/t/.install-lock', 1200, owner)).toContain(
      "printf %s 'gen-2' > '/home/u/t/.install-lock/.quirky-fence-owner';"
    )
  })

  it('moves GC candidates to a sibling tombstone with a rename', () => {
    expect(moveRemoteTreeCommand('/relay/old', '/relay/old.gc-tombstone')).toContain(
      "mv '/relay/old' '/relay/old.gc-tombstone'"
    )
  })

  it('bounds real POSIX GC output with more than the exec-cap stage population', async () => {
    const fixture = createRelayGcListingFixture()
    try {
      const paths = await readUncappedRelayGcPaths(fixture.findCommand)
      expect(paths.join('\n').length).toBeGreaterThan(SSH_EXEC_OUTPUT_CAP_CHARS)
      const cappedRaw = await runCappedRelayGcShellCommand(`${fixture.findCommand} | LC_ALL=C sort`)
      expect(cappedRaw.length).toBe(SSH_EXEC_OUTPUT_CAP_CHARS)
      for (const name of fixture.validNames) {
        expect(cappedRaw).not.toContain(join(fixture.root, name))
      }

      const output = await runCappedRelayGcShellCommand(listRelayBaseDirsCommand(fixture.root))
      const entries = output.trim().split('\n')

      expect([...entries].sort()).toEqual(['relay-0.1.0+aaa', 'relay-0.1.0+bbb'])
      expect(Buffer.byteLength(output)).toBeLessThan(1_024)
      expect(entries.length).toBeLessThanOrEqual(MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES)

      fixture.fillValidEntryBoundary()
      const validNames = new Set(fixture.validNames)
      const unboundedEntries = (await readUncappedRelayGcPaths(fixture.findCommand))
        .map((path) => basename(path))
        .filter((name) => validNames.has(name))
      expect(unboundedEntries).toHaveLength(65)
      const boundedOutput = await runCappedRelayGcShellCommand(
        listRelayBaseDirsCommand(fixture.root)
      )
      const boundedEntries = boundedOutput.trim().split('\n')
      expect(boundedEntries).toEqual(unboundedEntries.slice(0, 64))
      expect(boundedEntries).toHaveLength(64)
      expect(new Set(boundedEntries).size).toBe(64)
      expect(Buffer.byteLength(boundedOutput)).toBeLessThan(1_024)
    } finally {
      fixture.dispose()
    }
  }, 30_000)

  it('fails closed when real POSIX GC enumeration fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'quirky-relay-gc-failure-'))
    try {
      const command = `find() { return 23; }\n${listRelayBaseDirsCommand(root)}`
      await expect(runShellCommand(command)).rejects.toThrow('shell exited 1')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('computes install-lock age on the remote host clock', () => {
    const posixCommand = lockAgeSecondsCommand('/home/me/.quirky-remote/relay/.install-lock')

    expect(posixCommand).toContain('date +%s')
    expect(posixCommand).toContain('echo "$age"')
  })

  it('serializes stale recovery with unbounded numbered sibling claims', () => {
    const posixCommand = tryStealInstallLockCommand(
      posix,
      '/home/me/.quirky-remote/relay/.install-lock',
      20 * 60
    )

    expect(posixCommand).toContain('.install-lock')
    expect(posixCommand).toContain('steal_root="$lock_dir.steal";')
    expect(posixCommand).toContain('steal_generation')
    expect(posixCommand).toContain('mtime=${lock_key%%:*}')
    expect(posixCommand).toContain('-gt 1200')
    expect(posixCommand).toContain('current_mtime')
    expect(posixCommand).toContain('steal_generation + 1')
    expect(posixCommand).not.toContain('.next.')
    expect(posixCommand).toContain('trap')
  })

  it('recovers past more than eight orphaned claims without removing other claims', () => {
    const root = mkdtempSync(join(tmpdir(), 'quirky-install-lock-'))
    try {
      const lockDir = join(root, '.install-lock')
      mkdirSync(lockDir)
      const staleDate = new Date(Date.now() - 60 * 60_000)
      utimesSync(lockDir, staleDate, staleDate)
      const lockMtimeSeconds = Math.floor(statSync(lockDir).mtimeMs / 1000)
      for (let i = 0; i < 12; i++) {
        const orphan = `${lockDir}.steal.${i}`
        mkdirSync(orphan)
        utimesSync(orphan, staleDate, staleDate)
      }

      const command = tryStealInstallLockCommand(posix, lockDir, 20 * 60)
      const output = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })

      expect(output.trim()).toBe('OK')
      expect(existsSync(lockDir)).toBe(true)
      expect(
        readdirSync(root)
          .filter((name) => name.includes('.steal.'))
          .sort()
      ).toEqual(Array.from({ length: 12 }, (_, i) => `.install-lock.steal.${i}`).sort())
      expect(existsSync(`${lockDir}.steal.12`)).toBe(false)
      expect(Math.floor(statSync(lockDir).mtimeMs / 1000)).toBeGreaterThan(lockMtimeSeconds)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('atomically replaces a fresh POSIX lock only after the execution host changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'quirky-install-lock-reboot-'))
    try {
      const lockDir = join(root, '.install-lock')
      const acquire = tryCreateInstallLockCommand(nativePosix, lockDir)
      const recover = tryStealInstallLockCommand(nativePosix, lockDir, 20 * 60)

      expect((await runShellCommand(acquire)).trim()).toBe('OK')
      const currentBootId = readFileSync(join(lockDir, '.boot-id'), 'utf8').trim()
      expect(currentBootId).toMatch(/^(?:darwin|linux):/u)
      expect((await runShellCommand(recover)).trim()).toBe('BUSY')

      const previousBootId =
        nativePosix.os === 'darwin' ? 'darwin:0' : 'linux:00000000-0000-0000-0000-000000000000:0'
      writeFileSync(join(lockDir, '.boot-id'), previousBootId)
      const outputs = await Promise.all(Array.from({ length: 32 }, () => runShellCommand(recover)))

      expect(outputs.filter((output) => output.trim() === 'REBOOT_OK')).toHaveLength(1)
      expect(readFileSync(join(lockDir, '.boot-id'), 'utf8').trim()).toBe(currentBootId)
      expect(readdirSync(root).some((name) => name.includes('.tombstone'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps a fresh legacy POSIX lock when no boot identity is available', async () => {
    const root = mkdtempSync(join(tmpdir(), 'quirky-install-lock-legacy-'))
    try {
      const lockDir = join(root, '.install-lock')
      mkdirSync(lockDir)

      const output = await runShellCommand(
        tryStealInstallLockCommand(nativePosix, lockDir, 20 * 60)
      )

      expect(output.trim()).toBe('BUSY')
      expect(existsSync(lockDir)).toBe(true)

      writeFileSync(join(lockDir, '.boot-id'), 'partial')
      expect(
        (await runShellCommand(tryStealInstallLockCommand(nativePosix, lockDir, 20 * 60))).trim()
      ).toBe('BUSY')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('lets only one POSIX caller move and recreate a stale install lock', async () => {
    const root = mkdtempSync(join(tmpdir(), 'quirky-install-lock-race-'))
    try {
      const lockDir = join(root, '.install-lock')
      mkdirSync(lockDir)
      const staleDate = new Date(Date.now() - 60 * 60_000)
      utimesSync(lockDir, staleDate, staleDate)
      const command = tryStealInstallLockCommand(posix, lockDir, 20 * 60)
      const outputs = await Promise.all(Array.from({ length: 64 }, () => runShellCommand(command)))
      const okCount = outputs.filter((output) => output.trim().endsWith('OK')).length

      expect(okCount).toBe(1)
      expect(existsSync(lockDir)).toBe(true)
      expect(readdirSync(root).some((name) => name.includes('.tombstone'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
