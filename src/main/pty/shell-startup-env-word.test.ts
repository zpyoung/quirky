import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { __resetShellStartupEnvCache, readShellStartupEnvVar } from './shell-startup-env'

let home: string | undefined

afterEach(() => {
  if (home) {
    rmSync(home, { recursive: true, force: true })
  }
  __resetShellStartupEnvCache()
})

it('joins adjacent quoted and bare parts into one word, as the shell does', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-shell-startup-env-'))
  home = dir
  const values = [
    '"$HOME/.config"',
    '"$HOME"/.config',
    '"$HOME"/".config"',
    `"$HOME"'/.config'`,
    '$HOME/".config"',
    '~/".config"'
  ]
  const resolved = values.map((value) => {
    __resetShellStartupEnvCache()
    writeFileSync(join(dir, '.bash_profile'), `export XDG_CONFIG_HOME=${value}\n`)
    return readShellStartupEnvVar('XDG_CONFIG_HOME', dir, '/bin/bash', undefined)
  })
  expect(resolved).toEqual(values.map(() => `${dir}/.config`))
})
