import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  getFishClaudeShellFunction,
  getPosixClaudeShellFunction
} from '../../shared/claude-shell-function'
const FISH =
  ['/opt/homebrew/bin/fish', '/usr/local/bin/fish', '/usr/bin/fish'].find(existsSync) ??
  '/usr/bin/fish'
const roots: string[] = []
afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})
function fishInit({ args }: { args: string[] | null }): string {
  const init = args?.[2]
  if (!init) {
    throw new Error('fish launch was not wrapped')
  }
  return init
}
async function composed() {
  const local = await import('../providers/local-pty-shell-ready')
  const daemon = await import('../daemon/shell-ready')
  const localBash = await import('../providers/local-pty-shell-ready-bash-rcfile')
  const daemonBash = await import('../daemon/daemon-bash-shell-ready-rcfile')
  const zsh = await import('../zsh-startup-wrapper-builder')
  const localZsh = await import('../providers/local-pty-shell-ready-wrapper-fileset')
  const daemonZsh = await import('../daemon/daemon-zsh-shell-ready-wrapper-spec')
  return {
    zsh: [
      zsh.buildZshStartupHook(localZsh.getLocalZshWrapperSpec()),
      zsh.buildZshStartupHook(daemonZsh.getDaemonZshWrapperSpec())
    ],
    bash: [
      localBash.getBashShellReadyRcfileContent(),
      daemonBash.getDaemonBashShellReadyRcfileContent()
    ],
    fish: [
      fishInit(local.getShellLaunchConfig(FISH, ['ready'])),
      fishInit(daemon.getShellLaunchConfig(FISH, ['ready']))
    ]
  }
}

it('gives every composed shell startup and the plain fish vendor snippet the claude function', async () => {
  const on = await composed()
  for (const text of [...on.bash, ...on.zsh]) {
    expect(text).toContain('QUIRKY_CLAUDE_INJECTED_CONFIG_DIR')
  }
  const { getFishVendorConfSnippet } = await import('../fish-xdg-data-dirs-handoff')
  expect(getFishClaudeShellFunction()).toContain('function claude')
  expect(getFishVendorConfSnippet()).toContain(getFishClaudeShellFunction())
})

it.each([
  ['bash', '/bin/bash', ['--norc', '--noprofile']],
  ['zsh', '/bin/zsh', ['-f']],
  ['fish', FISH, ['--no-config']]
] as const)(
  'keeps the launch config after %s rc and selection changes',
  async (shell, binary, args) => {
    if (!existsSync(binary)) {
      return
    }
    const root = mkdtempSync(join(tmpdir(), 'claude-pin-shell-'))
    roots.push(root)
    const pointer = join(root, 'selected')
    const other = join(root, 'other-account')
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nprintf "%s\\n" "${CLAUDE_CONFIG_DIR-unset}"')
    chmodSync(join(bin, 'claude'), 0o700)
    writeFileSync(pointer, other)

    const setup =
      shell === 'fish'
        ? `set -gx CLAUDE_CONFIG_DIR ${other}\n${getFishClaudeShellFunction()}`
        : `export CLAUDE_CONFIG_DIR=${other}\n${getPosixClaudeShellFunction()}`
    for (const [pin, expected] of [
      [join(root, 'authorized account'), join(root, 'authorized account')],
      ['', 'unset']
    ]) {
      const result = spawnSync(binary, [...args, '-c', `${setup}\nclaude\ncommand claude`], {
        env: {
          HOME: root,
          PATH: `${bin}:/usr/bin:/bin`,
          QUIRKY_CLAUDE_PROFILE_POINTER: pointer,
          QUIRKY_CLAUDE_TERMINAL_CONFIG_DIR: pin
        },
        encoding: 'utf8'
      })
      expect(result.status).toBe(0)
      expect(result.stdout).toBe(`${expected}\n${expected}\n`)
    }
  }
)

it.skipIf(!existsSync(FISH))(
  'defines both the ready hook and the claude function from the composed fish init',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'claude-fish-compose-'))
    roots.push(root)
    mkdirSync(join(root, 'bin'))
    writeFileSync(join(root, 'bin', 'claude'), '#!/bin/sh\nexit 0\n')
    chmodSync(join(root, 'bin', 'claude'), 0o700)
    const on = await composed()
    for (const init of on.fish) {
      const result = spawnSync(
        '/usr/bin/env',
        [
          '-i',
          `HOME=${root}`,
          `PATH=${join(root, 'bin')}:/usr/bin:/bin`,
          `QUIRKY_CLAUDE_PROFILE_POINTER=${join(root, 'selected')}`,
          FISH,
          '--no-config',
          '-c',
          `test (command -s claude) = '${join(root, 'bin', 'claude')}'; or exit 97\n${init}\nfunctions -q claude; and echo CLAUDE-FN\nfunctions -q __quirky_shell_ready_marker; and echo READY-HOOK`
        ],
        { encoding: 'utf8' }
      )
      expect(result.status).not.toBe(97)
      expect(result.stderr).toBe('')
      expect(result.stdout).toContain('CLAUDE-FN')
      expect(result.stdout).toContain('READY-HOOK')
    }
  }
)
