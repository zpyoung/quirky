import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runProcess } from '@quirky/process-host'
import {
  QUIRKYD_LOG_FILENAME,
  QUIRKYD_PID_FILENAME,
  QUIRKYD_READINESS_FILENAME
} from './quirkyd-remote-host-support'
import { quirkydLaunchCommand } from './quirkyd-remote-launch'
import { getRemoteHostPlatform } from '../../ssh/ssh-remote-platform'

// The readiness file carries the pairing offer's device token: under a login umask of 022 it must
// still come out owner-only, and so must the slot and `~/.quirky-remote` that hold it.

const posix = getRemoteHostPlatform('linux-x64')
const READY_LINE = '{"type":"quirky_server_ready","pairing":{"url":"quirky://pair#token"}}'

let home: string
let baseDir: string
let slotDir: string

function mode(path: string): number {
  return statSync(path).mode & 0o777
}

function writeEntry(dir: string, before = ''): void {
  writeFileSync(join(dir, 'quirkyd.js'), `${before}console.log(${JSON.stringify(READY_LINE)})\n`)
}

async function launchUnderLoginUmask(): Promise<void> {
  const command = quirkydLaunchCommand(posix, {
    remoteInstallDir: slotDir,
    // No runtime marker selects the legacy host runtime; /bin/sh rejects V8 flags, so a JS one stands in.
    nodePath: process.execPath,
    fullVersion: '0.2.0+bb01',
    userDataDir: join(home, '.quirky'),
    bindHost: '127.0.0.1',
    port: 7777,
    activationRoot: join(baseDir, '.quirkyd-activation-transaction')
  })
  await runProcess({ program: '/bin/sh', args: ['-c', `umask 022; ${command}`], timeoutMs: 10_000 })
  const readiness = join(slotDir, QUIRKYD_READINESS_FILENAME)
  const deadline = Date.now() + 5_000
  while (!readFileSync(readiness, 'utf8').includes(READY_LINE) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe.skipIf(process.platform === 'win32')('quirkyd launch file modes', () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'quirkyd-launch-modes-'))
    baseDir = join(home, '.quirky-remote')
    slotDir = join(baseDir, 'quirkyd-0.2.0+bb01')
    mkdirSync(slotDir, { recursive: true, mode: 0o755 })
    chmodSync(baseDir, 0o755)
    chmodSync(slotDir, 0o755)
    writeEntry(slotDir)
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  it('creates the readiness, pid and log files owner-only', async () => {
    await launchUnderLoginUmask()

    expect(readFileSync(join(slotDir, QUIRKYD_READINESS_FILENAME), 'utf8')).toContain(READY_LINE)
    expect(mode(join(slotDir, QUIRKYD_READINESS_FILENAME))).toBe(0o600)
    expect(mode(join(slotDir, QUIRKYD_PID_FILENAME))).toBe(0o600)
    expect(mode(join(slotDir, QUIRKYD_LOG_FILENAME))).toBe(0o600)
  })

  it('tightens files and directories an earlier build left readable', async () => {
    for (const name of [QUIRKYD_READINESS_FILENAME, QUIRKYD_PID_FILENAME, QUIRKYD_LOG_FILENAME]) {
      writeFileSync(join(slotDir, name), 'old', { mode: 0o644 })
      chmodSync(join(slotDir, name), 0o644)
    }

    await launchUnderLoginUmask()

    expect(mode(join(slotDir, QUIRKYD_READINESS_FILENAME))).toBe(0o600)
    expect(mode(join(slotDir, QUIRKYD_PID_FILENAME))).toBe(0o600)
    expect(mode(join(slotDir, QUIRKYD_LOG_FILENAME))).toBe(0o600)
    expect(mode(slotDir)).toBe(0o700)
    expect(mode(baseDir)).toBe(0o700)
  })

  // Regression (#31125): git, terminals and agents the daemon spawns create the user's files.
  it('runs the daemon itself at the login umask', async () => {
    writeEntry(
      slotDir,
      "require('node:fs').mkdirSync('daemon-dir'); require('node:fs').writeFileSync('daemon-file', '');"
    )

    await launchUnderLoginUmask()

    expect(mode(join(slotDir, 'daemon-file'))).toBe(0o644)
    expect(mode(join(slotDir, 'daemon-dir'))).toBe(0o755)
    expect(mode(join(slotDir, QUIRKYD_READINESS_FILENAME))).toBe(0o600)
    expect(mode(join(slotDir, QUIRKYD_PID_FILENAME))).toBe(0o600)
    expect(mode(join(slotDir, QUIRKYD_LOG_FILENAME))).toBe(0o600)
  })

  it('leaves a parent that is not ~/.quirky-remote alone', async () => {
    slotDir = join(home, 'custom-slot')
    mkdirSync(slotDir, { mode: 0o755 })
    chmodSync(home, 0o755)
    writeEntry(slotDir)

    await launchUnderLoginUmask()

    expect(mode(home)).toBe(0o755)
    expect(mode(slotDir)).toBe(0o700)
  })
})
