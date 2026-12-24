import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/ssh-remote-platform'
import { tryStealInstallLockCommand } from '../install/remote-install-lock-commands'
import { posixExclusiveMkdir } from '../install/remote-exclusive-mkdir'
import { serializedStateMutationCommand } from './quirkyd-state-snapshot'
import { QUIRKYD_STATE_MUTATION_LOCK_DIRNAME } from './quirkyd-state-snapshot-members'

const host = getRemoteHostPlatform(process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64')
let base: string
let mutationLock: string
let env: NodeJS.ProcessEnv

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'quirky-state-mutation-mkdir-race-'))
  mutationLock = join(base, QUIRKYD_STATE_MUTATION_LOCK_DIRNAME)
  const bin = join(base, 'bin')
  mkdirSync(bin)
  // uutils 0.2.2 can return success after a competing caller creates and claims the directory.
  writeFileSync(
    join(bin, 'mkdir'),
    `#!/bin/sh
if [ "$1" != "$RACE_DIRECTORY" ]; then exec /bin/mkdir "$@"; fi
if [ -e "$1" ]; then exit 1; fi
PATH="$ORIGINAL_PATH"
${posixExclusiveMkdir('"$1"')} || exit 1
exit 0
`,
    { mode: 0o755 }
  )
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    RACE_DIRECTORY: mutationLock,
    ORIGINAL_PATH: process.env.PATH
  }
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

function sh(command: string): string {
  return execFileSync('/bin/sh', ['-c', command], {
    encoding: 'utf8',
    env,
    timeout: 10_000
  }).trim()
}

describe('state-mutation locks when mkdir misreports a concurrent EEXIST', () => {
  it.each(['fresh', 'abandoned'] as const)(
    'does not mutate state when another caller wins the %s directory before recording its pid',
    (state) => {
      if (state === 'abandoned') {
        mkdirSync(mutationLock)
        const old = new Date(Date.now() - 10 * 60_000)
        utimesSync(mutationLock, old, old)
      }

      expect(sh(serializedStateMutationCommand(base, 'echo MUTATED', 1, null))).toBe(
        'STATE_MUTATION_BUSY'
      )
      expect(existsSync(join(mutationLock, '.mkdir-owner'))).toBe(true)
      expect(existsSync(join(mutationLock, 'pid'))).toBe(false)
    }
  )

  it('does not replace an exited owner while another caller is claiming the mutation lock', () => {
    const lock = join(base, '.install-lock')
    const fileName = '.quirky-fence-owner'
    mkdirSync(lock)
    writeFileSync(join(lock, fileName), 't-exited')
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(lock, old, old)

    expect(
      sh(
        tryStealInstallLockCommand(
          host,
          lock,
          20 * 60,
          { fileName, token: 't-relaunch' },
          { fileName, token: 't-exited', quietSeconds: 180, mutationLock }
        )
      )
    ).toBe('BUSY')
    expect(readFileSync(join(lock, fileName), 'utf8')).toBe('t-exited')
    expect(existsSync(join(mutationLock, '.mkdir-owner'))).toBe(true)
    expect(existsSync(join(mutationLock, 'pid'))).toBe(false)
  })

  it('still excludes a live older holder without a mkdir ownership marker', () => {
    mkdirSync(mutationLock)
    writeFileSync(join(mutationLock, 'pid'), String(process.pid))

    expect(sh(serializedStateMutationCommand(base, 'echo MUTATED', 1, null))).toBe(
      'STATE_MUTATION_BUSY'
    )
    expect(readFileSync(join(mutationLock, 'pid'), 'utf8')).toBe(String(process.pid))
    expect(existsSync(join(mutationLock, '.mkdir-owner'))).toBe(false)
  })
})
