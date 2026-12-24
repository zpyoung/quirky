import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/ssh-remote-platform'
import {
  tryCreateInstallLockCommand,
  tryStealInstallLockCommand
} from './remote-install-lock-commands'

const host = getRemoteHostPlatform(process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64')
const owner = { fileName: '.quirky-fence-owner', token: 'new-install' }
const previousBootId =
  host.os === 'darwin' ? 'darwin:0' : 'linux:00000000-0000-0000-0000-000000000000:0'

/** Runs every caller past mkdir's existence check before allowing any directory creation. */
async function raceMkdir(
  root: string,
  lockDir: string,
  target: string,
  command: string
): Promise<string[]> {
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(
    join(bin, 'mkdir'),
    `#!/bin/sh
if [ "$1" != "$RACE_DIRECTORY" ]; then exec /bin/mkdir "$@"; fi
if [ -e "$1" ]; then exit 1; fi
printf 'mkdir-ready\\n'
read -r proceed || exit 1
/bin/mkdir "$@" 2>/dev/null || [ -d "$1" ]
`,
    { mode: 0o755 }
  )
  // uutils 0.2.2 returns success for EEXIST after its initial existence check passes.
  const children = Array.from({ length: 8 }, () =>
    spawn(
      '/bin/sh',
      [
        '-c',
        `
mv() {
  case "$2" in
    "$RACE_LOCK".tombstone.*)
      printf 'rename-ready\\n'
      read -r proceed || return 1
      ;;
  esac
  command mv "$@"
}
${command}`
      ],
      {
        stdio: 'pipe',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          RACE_DIRECTORY: target,
          RACE_LOCK: lockDir
        },
        signal: AbortSignal.timeout(10_000)
      }
    )
  )
  const mkdirReady = new Set<(typeof children)[number]>()
  const settled = new Set<(typeof children)[number]>()
  const pendingRenames: (typeof children)[number][] = []
  let activeRename: (typeof children)[number] | undefined
  const releaseNextRename = (): void => {
    if (settled.size !== children.length || activeRename) {
      return
    }
    activeRename = pendingRenames.shift()
    activeRename?.stdin.end('continue\n')
  }
  try {
    return await Promise.all(
      children.map(
        (child) =>
          new Promise<string>((resolve, reject) => {
            const output: string[] = []
            let stderr = ''
            createInterface({ input: child.stdout }).on('line', (line) => {
              if (line === 'mkdir-ready') {
                mkdirReady.add(child)
                if (mkdirReady.size === children.length) {
                  for (const waiting of children) {
                    waiting.stdin.write('continue\n')
                  }
                }
              } else if (line === 'rename-ready') {
                settled.add(child)
                pendingRenames.push(child)
                releaseNextRename()
              } else {
                output.push(line)
              }
            })
            child.stderr.setEncoding('utf8')
            child.stderr.on('data', (chunk) => {
              stderr += chunk
            })
            child.on('error', reject)
            child.stdin.on('error', reject)
            child.on('close', (code) => {
              settled.add(child)
              if (activeRename === child) {
                activeRename = undefined
              }
              releaseNextRename()
              if (code === 0) {
                resolve(output.join('\n').trim())
              } else {
                reject(new Error(`shell exited ${code}: ${stderr}`))
              }
            })
          })
      )
    )
  } finally {
    for (const child of children) {
      child.stdin.end()
      if (child.exitCode === null) {
        child.kill()
      }
    }
  }
}

describe('install locks when mkdir misreports a concurrent EEXIST', () => {
  it.each(['fresh', 'stale', 'reboot'] as const)('admits exactly one %s install', async (state) => {
    const root = mkdtempSync(join(tmpdir(), 'quirky-install-lock-mkdir-race-'))
    const lockDir = join(root, '.install-lock')
    try {
      if (state !== 'fresh') {
        mkdirSync(lockDir)
        if (state === 'reboot') {
          writeFileSync(join(lockDir, '.boot-id'), previousBootId)
        } else {
          const staleDate = new Date(Date.now() - 60 * 60_000)
          utimesSync(lockDir, staleDate, staleDate)
        }
      }
      const command =
        state === 'fresh'
          ? tryCreateInstallLockCommand(host, lockDir, owner)
          : tryStealInstallLockCommand(host, lockDir, 20 * 60, owner)
      const outputs = await raceMkdir(
        root,
        lockDir,
        state === 'fresh' ? lockDir : `${lockDir}.steal.0`,
        command
      )
      const success = state === 'reboot' ? 'REBOOT_OK' : 'OK'
      expect(
        outputs.filter((output) => output === success),
        outputs.join('\n')
      ).toHaveLength(1)
      expect(outputs.filter((output) => output === 'BUSY')).toHaveLength(7)
      expect(readFileSync(join(lockDir, owner.fileName), 'utf8')).toBe(owner.token)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not overwrite an install that wins directory creation after the stale lock is moved', () => {
    const root = mkdtempSync(join(tmpdir(), 'quirky-install-lock-recreate-race-'))
    const lockDir = join(root, '.install-lock')
    try {
      mkdirSync(lockDir)
      const staleDate = new Date(Date.now() - 60 * 60_000)
      utimesSync(lockDir, staleDate, staleDate)
      const bin = join(root, 'bin')
      mkdirSync(bin)
      writeFileSync(
        join(bin, 'mkdir'),
        `#!/bin/sh
if [ "$1" = "$RACE_DIRECTORY" ]; then
  PATH="$ORIGINAL_PATH" /bin/sh -c "$OTHER_CREATE" >/dev/null || exit 1
  exit 0
fi
exec /bin/mkdir "$@"
`,
        { mode: 0o755 }
      )
      const output = execFileSync(
        '/bin/sh',
        ['-c', tryStealInstallLockCommand(host, lockDir, 20 * 60, owner)],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            ORIGINAL_PATH: process.env.PATH,
            RACE_DIRECTORY: lockDir,
            OTHER_CREATE: tryCreateInstallLockCommand(host, lockDir, {
              ...owner,
              token: 'other-install'
            })
          }
        }
      )
      expect(output.trim()).toBe('BUSY')
      expect(readFileSync(join(lockDir, owner.fileName), 'utf8')).toBe('other-install')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
