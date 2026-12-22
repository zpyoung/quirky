import { removeTreeSync } from '../../shared/tree-removal'
import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as Os from 'node:os'
import { join } from 'node:path'
import { isCodexManagedCommand, setupCodexHookHomes } from './hook-service-test-harness'

const { getPathMock, homedirMock } = vi.hoisted(() => ({
  getPathMock: vi.fn<(name: string) => string>(),
  homedirMock: vi.fn<() => string>()
}))

vi.mock('electron', () => ({
  app: {
    getPath: getPathMock
  }
}))

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return {
    ...actual,
    homedir: homedirMock
  }
})

import { CodexHookService } from './hook-service'
import { runExclusivelyForCodexTrustConfig } from './codex-trust-config-mutation-queue'

const homes = setupCodexHookHomes(homedirMock, getPathMock)

function localManagedCodexEvents(): string[] {
  return [
    'Interrupt',
    'PermissionRequest',
    'PostToolUse',
    'PreToolUse',
    'SessionStart',
    'Stop',
    'SubagentStart',
    'SubagentStop',
    'UserPromptSubmit'
  ]
}

describe('CodexHookService', () => {
  // Why (#16441): install promotes in-Quirky approvals into ~/.codex/config.toml
  // and mirrors that file into the managed home, so holding only the runtime
  // lane still lets it land inside a real-home grant's capture->restore window.
  it('waits for an in-flight mutation of the system config.toml', async () => {
    const systemCodexHome = join(homes.tmpHome, '.codex')
    mkdirSync(systemCodexHome, { recursive: true })
    writeFileSync(join(systemCodexHome, 'config.toml'), 'approval_policy = "on-request"\n', 'utf-8')
    const managedHooksJsonPath = join(homes.userDataDir, 'codex-runtime-home', 'home', 'hooks.json')
    let releaseGrant!: () => void
    const grantHoldingSystemConfig = new Promise<void>((resolve) => {
      releaseGrant = resolve
    })
    const held = runExclusivelyForCodexTrustConfig(
      join(systemCodexHome, 'config.toml'),
      () => grantHoldingSystemConfig
    )

    const install = new CodexHookService().install()
    await new Promise((resolve) => setImmediate(resolve))
    expect(existsSync(managedHooksJsonPath)).toBe(false)

    releaseGrant()
    await held
    await expect(install).resolves.toMatchObject({ state: 'installed' })
    expect(existsSync(managedHooksJsonPath)).toBe(true)
  })

  it('makes the user-hook refresh wait for the system config.toml too', async () => {
    const systemCodexHome = join(homes.tmpHome, '.codex')
    mkdirSync(systemCodexHome, { recursive: true })
    writeFileSync(join(systemCodexHome, 'config.toml'), 'approval_policy = "on-request"\n', 'utf-8')
    const managedHooksJsonPath = join(homes.userDataDir, 'codex-runtime-home', 'home', 'hooks.json')
    let releaseGrant!: () => void
    const held = runExclusivelyForCodexTrustConfig(
      join(systemCodexHome, 'config.toml'),
      () =>
        new Promise<void>((resolve) => {
          releaseGrant = resolve
        })
    )

    const refresh = new CodexHookService().refreshRuntimeUserHooks()
    await new Promise((resolve) => setImmediate(resolve))
    expect(existsSync(managedHooksJsonPath)).toBe(false)

    releaseGrant()
    await held
    await refresh
    expect(existsSync(managedHooksJsonPath)).toBe(true)
  })

  it('installs PermissionRequest with trust so Codex approval prompts reach Quirky', async () => {
    const systemCodexHome = join(homes.tmpHome, '.codex')
    mkdirSync(systemCodexHome, { recursive: true })
    writeFileSync(
      join(systemCodexHome, 'config.toml'),
      'model = "gpt-5.2-codex"\napproval_policy = "on-request"\n',
      'utf-8'
    )

    const status = await new CodexHookService().install()

    expect(status.state).toBe('installed')

    const managedCodexHome = join(homes.userDataDir, 'codex-runtime-home', 'home')
    const hooksConfig = JSON.parse(readFileSync(join(managedCodexHome, 'hooks.json'), 'utf-8')) as {
      hooks: Record<string, { hooks?: { command?: string }[] }[]>
    }

    expect(Object.keys(hooksConfig.hooks).sort()).toEqual(localManagedCodexEvents())
    expect(
      isCodexManagedCommand(hooksConfig.hooks.PermissionRequest?.[0]?.hooks?.[0]?.command)
    ).toBe(true)

    const trustConfig = readFileSync(join(managedCodexHome, 'config.toml'), 'utf-8')
    expect(trustConfig).toContain('model = "gpt-5.2-codex"')
    expect(trustConfig).toContain('approval_policy = "on-request"')
    expect(trustConfig).toContain(':permission_request:0:0')
  })

  it('reports, instead of writing, approvals a mirrored inline hooks.state cannot take', async () => {
    const systemCodexHome = join(homes.tmpHome, '.codex')
    mkdirSync(systemCodexHome, { recursive: true })
    writeFileSync(join(systemCodexHome, 'config.toml'), 'hooks = { state = {} }\n', 'utf-8')

    const status = await new CodexHookService().install()

    expect(status).toMatchObject({
      state: 'error',
      detail: expect.stringContaining('defines hook approvals in a form Quirky cannot add to')
    })
    const managedToml = join(homes.userDataDir, 'codex-runtime-home', 'home', 'config.toml')
    expect(readFileSync(managedToml, 'utf-8')).not.toContain('[hooks.state.')
  })

  it('installs managed hooks + trust into a per-account self-contained home, not the shared mirror', async () => {
    const systemCodexHome = join(homes.tmpHome, '.codex')
    mkdirSync(systemCodexHome, { recursive: true })
    writeFileSync(join(systemCodexHome, 'config.toml'), 'approval_policy = "on-request"\n', 'utf-8')

    const perAccountHome = join(homes.userDataDir, 'codex-accounts', 'account-1', 'home')
    mkdirSync(perAccountHome, { recursive: true })
    writeFileSync(join(perAccountHome, '.quirky-managed-home'), 'account-1\n', 'utf-8')

    const status = await new CodexHookService().install(perAccountHome)
    expect(status.state).toBe('installed')

    // Hooks + trust land in THIS account's home.
    const hooksConfig = JSON.parse(readFileSync(join(perAccountHome, 'hooks.json'), 'utf-8')) as {
      hooks: Record<string, unknown>
    }
    expect(Object.keys(hooksConfig.hooks).sort()).toEqual(localManagedCodexEvents())
    const trustConfig = readFileSync(join(perAccountHome, 'config.toml'), 'utf-8')
    expect(trustConfig).toContain('approval_policy = "on-request"')
    expect(trustConfig).toContain(':permission_request:0:0')

    // The shared runtime mirror is never touched by a per-account install.
    expect(existsSync(join(homes.userDataDir, 'codex-runtime-home', 'home', 'hooks.json'))).toBe(
      false
    )
    // ~/.codex is only read for canonical config, never mutated with hooks.
    expect(existsSync(join(systemCodexHome, 'hooks.json'))).toBe(false)
  })

  it('drops plugin manager metadata from runtime hooks.json during install', async () => {
    const managedCodexHome = join(homes.userDataDir, 'codex-runtime-home', 'home')
    mkdirSync(managedCodexHome, { recursive: true })
    writeFileSync(
      join(managedCodexHome, 'hooks.json'),
      `${JSON.stringify({
        hooks: {},
        _managed: {
          'compound-engineering': {
            Stop: [0]
          }
        }
      })}\n`,
      'utf-8'
    )

    expect((await new CodexHookService().install()).state).toBe('installed')

    const hooksConfig = JSON.parse(readFileSync(join(managedCodexHome, 'hooks.json'), 'utf-8')) as {
      hooks: Record<string, unknown>
      _managed?: unknown
    }
    expect(hooksConfig._managed).toBeUndefined()
    expect(Object.keys(hooksConfig)).toEqual(['hooks'])
  })

  it('keeps hooks isolated by Quirky userData instead of mutating system ~/.codex', async () => {
    const systemCodexHome = join(homes.tmpHome, '.codex')
    const systemHooksPath = join(systemCodexHome, 'hooks.json')
    const existingSystemHooks = '{"hooks":{"Stop":[{"hooks":[{"command":"user-hook"}]}]}}\n'
    mkdirSync(systemCodexHome, { recursive: true })
    writeFileSync(systemHooksPath, existingSystemHooks, 'utf-8')

    const devUserDataDir = mkdtempSync(join(tmpdir(), 'quirky-dev-codex-user-data-'))
    const prodUserDataDir = mkdtempSync(join(tmpdir(), 'quirky-prod-codex-user-data-'))
    try {
      getPathMock.mockImplementation((name: string) => {
        if (name === 'userData') {
          return devUserDataDir
        }
        throw new Error(`unexpected app.getPath(${name})`)
      })
      process.env.QUIRKY_USER_DATA_PATH = devUserDataDir
      expect((await new CodexHookService().install()).state).toBe('installed')

      getPathMock.mockImplementation((name: string) => {
        if (name === 'userData') {
          return prodUserDataDir
        }
        throw new Error(`unexpected app.getPath(${name})`)
      })
      process.env.QUIRKY_USER_DATA_PATH = prodUserDataDir
      expect((await new CodexHookService().install()).state).toBe('installed')

      const devHooksPath = join(devUserDataDir, 'codex-runtime-home', 'home', 'hooks.json')
      const prodHooksPath = join(prodUserDataDir, 'codex-runtime-home', 'home', 'hooks.json')
      expect(existsSync(devHooksPath)).toBe(true)
      expect(existsSync(prodHooksPath)).toBe(true)
      const devHooks = JSON.parse(readFileSync(devHooksPath, 'utf-8')) as {
        hooks: Record<string, { hooks?: { command?: string }[] }[]>
      }
      const prodHooks = JSON.parse(readFileSync(prodHooksPath, 'utf-8')) as {
        hooks: Record<string, { hooks?: { command?: string }[] }[]>
      }
      expect(
        devHooks.hooks.Stop?.some((definition) =>
          definition.hooks?.some((hook) => hook.command === 'user-hook')
        )
      ).toBe(true)
      expect(
        prodHooks.hooks.Stop?.some((definition) =>
          definition.hooks?.some((hook) => hook.command === 'user-hook')
        )
      ).toBe(true)
      expect(
        devHooks.hooks.PreToolUse?.some((definition) =>
          isCodexManagedCommand(definition.hooks?.[0]?.command)
        )
      ).toBe(true)
      expect(
        prodHooks.hooks.PreToolUse?.some((definition) =>
          isCodexManagedCommand(definition.hooks?.[0]?.command)
        )
      ).toBe(true)
      expect(readFileSync(systemHooksPath, 'utf-8')).toBe(existingSystemHooks)
    } finally {
      process.env.QUIRKY_USER_DATA_PATH = homes.userDataDir
      removeTreeSync(devUserDataDir)
      removeTreeSync(prodUserDataDir)
    }
  })
})
