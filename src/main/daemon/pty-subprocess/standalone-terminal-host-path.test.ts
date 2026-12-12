import { afterEach, describe, expect, it, vi } from 'vitest'
import { TERMINAL_HOST_BIN_ENV } from '../daemon-child-environment'
import {
  consumeDaemonTerminalHostEnvironment,
  resolveOptionalTerminalHost
} from './standalone-terminal-host-path'

const itOnNodeDarwin = process.platform === 'darwin' && !process.versions.bun ? it : it.skip

afterEach(() => {
  vi.unstubAllEnvs()
  consumeDaemonTerminalHostEnvironment()
})

describe('inferred macOS terminal host', () => {
  itOnNodeDarwin.each([
    [
      'the app bundle',
      '/Apps/Quirky.app/Contents/Resources/app.asar.unpacked/out/main/daemon-entry.js',
      '/Apps/Quirky.app/Contents/Resources/bin/quirky-terminal-host',
      true
    ],
    [
      'the signed helper bundle',
      '/Apps/Quirky.app/Contents/Helpers/Quirky Agents.app/Contents/Resources/daemon/out/main/daemon-entry.js',
      '/Apps/Quirky.app/Contents/Helpers/Quirky Agents.app/Contents/Resources/daemon/bin/quirky-terminal-host',
      true
    ],
    [
      'a source checkout',
      '/work/quirky/out/main/daemon-entry.js',
      `/work/quirky/native/quirky-terminal-host/.build/darwin-${process.arch}/quirky-terminal-host`,
      false
    ],
    [
      'an unrecognized layout',
      '/opt/elsewhere/daemon-entry.js',
      '/opt/elsewhere/bin/quirky-terminal-host',
      true
    ]
  ])('chooses the executable beside %s', (_layout, entry, path, verifyInstalledSignature) => {
    consumeDaemonTerminalHostEnvironment(undefined, entry)

    expect(resolveOptionalTerminalHost()).toEqual({ path, verifyInstalledSignature })
  })

  itOnNodeDarwin('lets the bundled entry, not an inherited override, select the executable', () => {
    vi.stubEnv(TERMINAL_HOST_BIN_ENV, '/tmp/other-host')

    consumeDaemonTerminalHostEnvironment(
      undefined,
      '/Apps/Quirky.app/Contents/Resources/app.asar.unpacked/out/main/daemon-entry.js'
    )

    expect(resolveOptionalTerminalHost()).toMatchObject({
      path: '/Apps/Quirky.app/Contents/Resources/bin/quirky-terminal-host',
      verifyInstalledSignature: true
    })
    expect(process.env[TERMINAL_HOST_BIN_ENV]).toBeUndefined()
  })
})
