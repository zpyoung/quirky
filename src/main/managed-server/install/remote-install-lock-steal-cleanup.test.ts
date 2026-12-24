import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/ssh-remote-platform'
import { tryStealInstallLockCommand } from './remote-install-lock-commands'

const host = getRemoteHostPlatform(process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64')
const roots: string[] = []

function abandonedInstall(): { root: string; lockDir: string; claim: string } {
  const root = mkdtempSync(join(tmpdir(), 'quirky steal cleanup-'))
  roots.push(root)
  const lockDir = join(root, '.install-lock')
  const claim = `${lockDir}.steal.0`
  const stale = new Date(Date.now() - 60 * 60_000)
  mkdirSync(lockDir)
  utimesSync(lockDir, stale, stale)
  mkdirSync(claim)
  writeFileSync(join(claim, '.mkdir-owner'), '')
  utimesSync(claim, stale, stale)
  return { root, lockDir, claim }
}

function recover(lockDir: string, prefix = '', env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(
    '/bin/sh',
    ['-c', `${prefix}\n${tryStealInstallLockCommand(host, lockDir, 20 * 60)}`],
    { encoding: 'utf8', env, timeout: 10_000 }
  ).trim()
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('leftover steal folders from a killed SSH install', () => {
  it('removes the old .install-lock.steal.N folders after a successful takeover', () => {
    const { root, lockDir } = abandonedInstall()

    expect(recover(lockDir)).toBe('OK')
    expect(readdirSync(root)).toEqual(['.install-lock'])
  })

  it('keeps abandoned predecessors while a fresh caller holds the next claim', () => {
    const { lockDir, claim } = abandonedInstall()
    const active = `${lockDir}.steal.1`
    mkdirSync(active)
    writeFileSync(join(active, '.mkdir-owner'), 'active caller')

    expect(recover(lockDir)).toBe('BUSY')
    expect(existsSync(claim)).toBe(true)
    expect(readFileSync(join(active, '.mkdir-owner'), 'utf8')).toBe('active caller')
  })

  it.each(['before cd', 'after stat'] as const)(
    'does not remove a folder another caller has just claimed (%s)',
    (timing) => {
      const { lockDir, claim } = abandonedInstall()
      const retired = `${claim}.retired`
      const replace = `replace_claim() {
  if [ ! -e "$RETIRED_CLAIM" ]; then
    command mv "$RACE_CLAIM" "$RETIRED_CLAIM" || return 1
    /bin/mkdir "$RACE_CLAIM" || return 1
    printf %s 'new caller' > "$RACE_CLAIM/.mkdir-owner" || return 1
  fi
}`
      const intercept =
        timing === 'before cd'
          ? `cd() {
  if [ "$1" = "$RACE_CLAIM" ]; then replace_claim || return 1; fi
  command cd "$@"
}`
          : `stat() {
  command stat "$@" || return $?
  if [ "$PWD" = "$RACE_CLAIM" ]; then replace_claim || return 1; fi
}`
      const output = recover(lockDir, `${replace}\n${intercept}`, {
        ...process.env,
        RACE_CLAIM: claim,
        RETIRED_CLAIM: retired
      })

      expect(output).toBe('OK')
      expect(readFileSync(join(claim, '.mkdir-owner'), 'utf8')).toBe('new caller')
      expect(existsSync(`${lockDir}.steal.1`)).toBe(false)
      expect(existsSync(join(retired, '.mkdir-owner'))).toBe(timing === 'before cd')
    }
  )

  it('preserves unexpected contents instead of recursively deleting an old claim', () => {
    const { lockDir, claim } = abandonedInstall()
    writeFileSync(join(claim, 'keep'), 'not a claim marker')
    const stale = new Date(Date.now() - 60 * 60_000)
    utimesSync(claim, stale, stale)

    expect(recover(lockDir)).toBe('OK')
    expect(readFileSync(join(claim, 'keep'), 'utf8')).toBe('not a claim marker')
  })
})
