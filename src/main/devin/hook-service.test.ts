import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse as parseJsonc } from 'jsonc-parser'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({
  homedirMock: vi.fn<() => string>()
}))

vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as Record<string, unknown>
  return {
    ...actual,
    homedir: homedirMock
  }
})

import { DevinHookService } from './hook-service'
import {
  getDevinConfigPath,
  getDevinManagedCommand,
  getDevinManagedScriptPath
} from './hook-settings'

describe('DevinHookService', () => {
  let homeDir: string

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'quirky-devin-home-'))
    homedirMock.mockReturnValue(homeDir)
    vi.stubEnv('APPDATA', join(homeDir, 'AppData', 'Roaming'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('installs managed hooks into user Devin config and posts to /hook/devin', () => {
    const status = new DevinHookService().install()

    expect(status.state).toBe('installed')
    expect(status.agent).toBe('devin')
    expect(status.configPath).toBe(getDevinConfigPath())
    expect(status.managedHooksPresent).toBe(true)

    const config = JSON.parse(readFileSync(getDevinConfigPath(), 'utf8')) as {
      hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]>
      agent?: { model: string }
    }
    for (const eventName of [
      'SessionStart',
      'UserPromptSubmit',
      'Stop',
      'PostCompaction',
      'SessionEnd'
    ]) {
      expect(config.hooks[eventName][0].hooks[0].command).toContain('devin-hook')
    }
    for (const eventName of ['PreToolUse', 'PostToolUse', 'PermissionRequest']) {
      expect(config.hooks[eventName][0].matcher).toBeUndefined()
    }
    const script = readFileSync(getDevinManagedScriptPath(), 'utf8')
    expect(script).toContain('/hook/devin')
    // Why: payload is piped to curl via stdin (`payload@-`) so it never lands
    // on the curl command line (EDR oversized-command-line false positive).
    expect(script).toContain('printf \'%s\' "$payload" | curl')
    expect(script).toContain('--data-urlencode "payload@-"')
    expect(script).not.toContain('--data-urlencode "payload=${payload}"')
  })

  it('preserves unrelated keys in Devin config when installing hooks', () => {
    const configPath = getDevinConfigPath()
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      `${JSON.stringify({ permissions: { mode: 'normal' }, hooks: {} }, null, 2)}\n`
    )

    new DevinHookService().install()

    const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
      permissions: { mode: string }
      hooks: Record<string, unknown>
    }
    expect(config.permissions.mode).toBe('normal')
    expect(config.hooks.UserPromptSubmit).toBeDefined()
  })

  it('installs when Devin config uses JSONC comments', () => {
    const configPath = getDevinConfigPath()
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      `{
  // user hooks
  "hooks": {}
}
`
    )

    const status = new DevinHookService().install()

    expect(status.state).toBe('installed')
    // Why: parse as JSONC, not JSON — asserting with JSON.parse would only pass once the
    // comment had been stripped, which is the regression this test exists to catch.
    expect(parseJsonc(readFileSync(configPath, 'utf8')).hooks.UserPromptSubmit).toBeDefined()
  })

  it('keeps user comments and unrelated formatting when installing and removing', () => {
    const configPath = getDevinConfigPath()
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      `{
  // keep me: chosen deliberately
  "permissions": { "mode": "normal" },
  /* block comment */
  "hooks": {
    // the user's own hook
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "mine.sh" }] }]
  }
}
`
    )

    const service = new DevinHookService()
    service.install()

    const installed = readFileSync(configPath, 'utf8')
    expect(installed).toContain('// keep me: chosen deliberately')
    expect(installed).toContain('/* block comment */')
    expect(installed).toContain("// the user's own hook")
    expect(installed).toContain('mine.sh')
    expect(parseJsonc(installed).permissions.mode).toBe('normal')
    expect(parseJsonc(installed).hooks.UserPromptSubmit).toBeDefined()

    service.remove()

    const removed = readFileSync(configPath, 'utf8')
    expect(removed).toContain('// keep me: chosen deliberately')
    expect(removed).toContain('mine.sh')
    expect(parseJsonc(removed).hooks.UserPromptSubmit).toBeUndefined()
  })

  it('surfaces read_config_from overlap in status detail', () => {
    const configPath = getDevinConfigPath()
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      `${JSON.stringify({ hooks: {}, read_config_from: { claude: true } }, null, 2)}\n`
    )

    const status = new DevinHookService().getStatus()

    expect(status.detail).toContain('read_config_from')
    expect(status.detail).toContain('claude')
  })

  it('reports not_installed when Devin config has no managed hooks', () => {
    const configPath = getDevinConfigPath()
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(configPath, `${JSON.stringify({ hooks: {} }, null, 2)}\n`)

    const status = new DevinHookService().getStatus()

    expect(status.state).toBe('not_installed')
    expect(status.managedHooksPresent).toBe(false)
  })

  it('remove clears managed hook commands from Devin config', () => {
    const service = new DevinHookService()
    const installed = service.install()
    expect(installed.state).toBe('installed')

    const removed = service.remove()

    expect(removed.state).toBe('not_installed')
    const configPath = getDevinConfigPath()
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>
    }
    const commands = Object.values(config.hooks).flatMap((definitions) =>
      definitions.flatMap((definition) => definition.hooks.map((hook) => hook.command))
    )
    expect(commands.some((command) => command.includes('devin-hook'))).toBe(false)
  })

  it('returns partial status when some managed hooks are missing', () => {
    const configPath = getDevinConfigPath()
    const scriptPath = getDevinManagedScriptPath()
    const command = getDevinManagedCommand(scriptPath)
    mkdirSync(dirname(configPath), { recursive: true })
    mkdirSync(dirname(scriptPath), { recursive: true })
    writeFileSync(scriptPath, '#!/bin/sh\n')

    // Only install the managed hook for UserPromptSubmit
    writeFileSync(
      configPath,
      `${JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }] } }, null, 2)}\n`
    )

    const status = new DevinHookService().getStatus()

    expect(status.state).toBe('partial')
    expect(status.managedHooksPresent).toBe(true)
    expect(status.detail).toContain('Stop')
    expect(status.detail).toContain('PreToolUse')
    expect(status.detail).toContain('PostToolUse')
    expect(status.detail).toContain('PermissionRequest')
    expect(status.detail).toContain('SessionStart')
    expect(status.detail).toContain('PostCompaction')
    expect(status.detail).toContain('SessionEnd')
  })
})
