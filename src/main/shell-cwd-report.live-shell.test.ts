import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getBashShellReadyRcfileContent } from './providers/local-pty-shell-ready-bash-rcfile'
import { getDaemonBashShellReadyRcfileContent } from './daemon/daemon-bash-shell-ready-rcfile'
import { getLocalZshWrapperSpec } from './providers/local-pty-shell-ready-wrapper-fileset'
import { getDaemonZshWrapperSpec } from './daemon/daemon-zsh-shell-ready-wrapper-spec'
import { buildZshStartupHook } from './zsh-startup-wrapper-builder'
import { getFishShellReadyInitCommand } from './shell-templates'

const hasShell = (shell: string) => spawnSync(shell, ['--version']).status === 0
const folderReport = '\x1b]7;file://localhost/HOME/sub%20%C3%A9%2541%23%3F\x07'
const promptMark = '\x1b]133;A\x07'

describe('prompt cwd reports', () => {
  let home: string
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-prompt-cwd-')))
    mkdirSync(join(home, 'sub é%41#?'))
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  for (const [name, shell, wrapper] of [
    ['local bash', 'bash', getBashShellReadyRcfileContent],
    ['daemon bash', 'bash', getDaemonBashShellReadyRcfileContent],
    ['local zsh', 'zsh', () => buildZshStartupHook(getLocalZshWrapperSpec())],
    ['daemon zsh', 'zsh', () => buildZshStartupHook(getDaemonZshWrapperSpec())]
  ] as const) {
    it.skipIf(!hasShell(shell))(
      `${name} reports cd before the next prompt and corrects a child's report`,
      () => {
        const wrapperPath = join(home, shell === 'zsh' ? 'zsh/.zshenv' : 'rcfile')
        mkdirSync(join(home, 'zsh'))
        writeFileSync(wrapperPath, wrapper())
        const profile = 'set -u\nexport LC_ALL=C.UTF-8\nPS1="USER> "\n'
        writeFileSync(join(home, '.bash_profile'), profile)
        writeFileSync(join(home, '.zshrc'), profile)
        const result = spawnSync(
          shell,
          shell === 'bash' ? ['--noprofile', '--rcfile', wrapperPath, '-i'] : ['-i'],
          {
            cwd: home,
            // an ASCII command creates the same UTF-8 path even under a minimal system locale
            input: "cd sub*\nfalse\nprintf '\\033]7;file:///foreign\\007'\nexit 0\n",
            encoding: 'utf8',
            env: {
              PATH: process.env.PATH ?? '/usr/bin:/bin',
              HOME: home,
              USER: 'quirky-test',
              ZDOTDIR: join(home, 'zsh'),
              QUIRKY_ORIG_ZDOTDIR: home,
              QUIRKY_SHELL_FEATURES: 'markers,ready',
              TERM: 'xterm'
            },
            timeout: 10_000
          }
        )
        expect(result.status).toBe(0)
        const output = `${result.stdout}${result.stderr}`.replaceAll(home, '/HOME')
        expect(output).toContain(`${folderReport}\x1b]133;D;0\x07${promptMark}`)
        expect(output).toContain(`${folderReport}\x1b]133;D;1\x07${promptMark}`)
        expect(output).toContain(
          `\x1b]7;file:///foreign\x07${folderReport}\x1b]133;D;0\x07${promptMark}`
        )
        expect(result.stderr).not.toContain('unbound variable')
        expect(output).toContain('USER> ')
      }
    )
  }

  it.skipIf(!hasShell('fish'))(
    'fish reports cd before readiness without replacing the user prompt or its own OSC 7',
    () => {
      const result = spawnSync(
        'fish',
        [
          '--no-config',
          '-c',
          `
function fish_prompt
  printf 'USER> '
end
${getFishShellReadyInitCommand('\\033]777;quirky-shell-ready\\007')}
cd sub*
emit fish_prompt
fish_prompt
printf '\\033]7;file:///foreign\\007'
emit fish_prompt
fish_prompt
`
        ],
        {
          cwd: home,
          encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: home },
          timeout: 10_000
        }
      )
      expect(result.status).toBe(0)
      const output = `${result.stdout}${result.stderr}`.replaceAll(home, '/HOME')
      expect(output).toContain(`${folderReport}\x1b]777;quirky-shell-ready\x07USER> `)
      expect(output).toContain(`\x1b]7;file:///foreign\x07${folderReport}USER> `)
    }
  )
})
