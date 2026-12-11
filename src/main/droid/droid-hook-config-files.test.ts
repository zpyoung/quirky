import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { isPlainObject } from '../agent-hooks/hooks-json-read'
import { wrapPosixHookCommand } from '../agent-hooks/posix-hook-command'
import { droidHookService } from './hook-service'
import { localDiskSftp } from '../agent-hooks/local-disk-sftp.test-fixture'

const EVENTS = [
  'Notification',
  'PermissionRequest',
  'PostToolUse',
  'PreToolUse',
  'SessionStart',
  'Stop',
  'SubagentStop',
  'UserPromptSubmit'
]
const USER_STOP = [{ hooks: [{ type: 'command', command: 'say done' }] }]
const USER_GUARD = [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard-rm' }] }]

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf-8'))
}

function managedEvents(events: unknown): string[] {
  return Object.entries(isPlainObject(events) ? events : {})
    .filter(([, definitions]) => JSON.stringify(definitions).includes('droid-hook.'))
    .map(([event]) => event)
    .sort()
}

describe('Droid managed hooks', () => {
  let home: string
  let factoryDir: string
  let hooksPath: string
  let settingsPath: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'quirky-droid-hooks-'))
    factoryDir = join(home, '.factory')
    hooksPath = join(factoryDir, 'hooks.json')
    settingsPath = join(factoryDir, 'settings.json')
    mkdirSync(factoryDir, { recursive: true })
    homedirMock.mockReturnValue(home)
    vi.stubEnv('FACTORY_HOME_OVERRIDE', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  // Droid's merge: each hooks.json event replaces the same settings.json event.
  function effectiveHooks(hooksFile = hooksPath): Record<string, unknown> {
    const hooks = existsSync(hooksFile) ? readJson(hooksFile) : {}
    return Object.assign({}, readJson(settingsPath).hooks, hooks)
  }

  it.each(['local', 'remote'] as const)(
    'adds %s managed hooks to hooks.json only for events it defines',
    async (target) => {
      const staleManaged = {
        hooks: [{ type: 'command', command: '/old/.quirky/agent-hooks/droid-hook.sh' }]
      }
      const settingsHooks = { Stop: [...USER_STOP, staleManaged], PreToolUse: USER_GUARD }
      writeFileSync(settingsPath, JSON.stringify({ model: 'x', hooks: settingsHooks }))
      const hooksFile = { Stop: USER_STOP, showHookOutput: false }
      writeFileSync(hooksPath, JSON.stringify(hooksFile))
      expect(droidHookService.getStatus()).toMatchObject({ state: 'not_installed' })

      const status =
        target === 'local'
          ? droidHookService.install()
          : await droidHookService.installRemote(localDiskSftp(), home)

      expect(status).toMatchObject({ state: 'installed', configPath: settingsPath })
      expect(managedEvents(readJson(hooksPath))).toEqual(['Stop'])
      expect(managedEvents(effectiveHooks())).toEqual(EVENTS)
      // The user's settings.json PreToolUse guard must still run.
      expect(effectiveHooks()).toMatchObject({
        Stop: [USER_STOP[0], {}],
        PreToolUse: [USER_GUARD[0], {}]
      })
      // Uninstall must disclose hooks.json while it carries Quirky's entries.
      expect(droidHookService.getStatus()).toMatchObject({
        state: 'installed',
        additionalConfigPaths: [hooksPath]
      })

      expect(droidHookService.remove()).toMatchObject({ state: 'not_installed' })
      expect(readJson(hooksPath)).toEqual(hooksFile)
      expect(readJson(settingsPath)).toEqual({
        model: 'x',
        hooks: { Stop: USER_STOP, PreToolUse: USER_GUARD }
      })
    }
  )

  it('keeps user commands that compose the managed script when reinstalling or removing hooks', () => {
    const script = '/old/.quirky/agent-hooks/droid-hook.sh'
    const composite = {
      hooks: [
        { type: 'command', command: `/bin/sh '${script}'; say done` },
        {
          type: 'command',
          command: `if [ -x "${script}" ]; then /bin/sh "${script}"; say done; fi`
        }
      ]
    }
    const standalone = {
      hooks: [{ type: 'command', command: `if [ -x "${script}" ]; then /bin/sh "${script}"; fi` }]
    }
    writeFileSync(settingsPath, JSON.stringify({ hooks: { Stop: [composite, standalone] } }))
    writeFileSync(hooksPath, JSON.stringify({ Stop: [composite, standalone] }))

    expect(droidHookService.install().state).toBe('installed')
    expect(droidHookService.remove().managedHooksPresent).toBe(false)
    expect(readJson(settingsPath)).toEqual({ hooks: { Stop: [composite] } })
    expect(readJson(hooksPath)).toEqual({ Stop: [composite] })
  })

  it('does not rewrite or back up files when only user and uncertain hooks are present', () => {
    const script = join(home, '.quirky', 'agent-hooks', 'droid-hook.sh')
    const command = wrapPosixHookCommand(script)
    const userHooks = {
      Stop: [
        {
          hooks: [
            { type: 'command', command: `${command}; my-post-hook` },
            { type: 'command', command: `printf '%s' '${script}'` },
            { type: 'command', command: `${script}.custom` },
            { type: 'command', command: 'node', args: ['my-wrapper', script] },
            { type: 'command', command, args: [] },
            { type: 'command', command, timeout: 2 },
            { type: 'command', command, statusMessage: 'user-customized' },
            { type: 'different', command },
            { type: 'command', command: 42 },
            { type: 'command', command: '/elsewhere/.orca/agent-hooks/droid-hook.sh' }
          ]
        },
        { command, matcher: 'Bash', metadata: { user: true } }
      ]
    }
    const settings = `\ufeff${JSON.stringify({ hooks: userHooks }, null, '\t')}\r\n`
    const hooks = ` ${JSON.stringify(userHooks)} \n\n`
    writeFileSync(settingsPath, settings)
    writeFileSync(hooksPath, hooks)

    expect(droidHookService.getStatus().managedHooksPresent).toBe(false)
    expect(droidHookService.remove()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    expect(readFileSync(settingsPath, 'utf-8')).toBe(settings)
    expect(readFileSync(hooksPath, 'utf-8')).toBe(hooks)
    expect(existsSync(`${settingsPath}.bak`)).toBe(false)
    expect(existsSync(`${hooksPath}.bak`)).toBe(false)
  })

  it.each(['hooks.json', 'hooks/hooks.json'] as const)(
    'removes owned entries once in %s without losing adjacent values or touching settings bytes',
    (relativePath) => {
      const target = join(factoryDir, relativePath)
      mkdirSync(join(factoryDir, 'hooks'))
      const command = wrapPosixHookCommand(join(home, '.quirky', 'agent-hooks', 'droid-hook.sh'))
      const stale = wrapPosixHookCommand("/old/QA ] && O'Brien; then /agent-hooks/droid-hook.sh")
      const user = { type: 'command', command: `my-prefix && ${command}` }
      const group = { matcher: 'Bash', routing: { target: 'user' } }
      const settings = '{ "hooks" : { "Stop": [] }, "model": "mine" }\r\n'
      const original = ` ${JSON.stringify({
        Stop: [
          { ...group, hooks: [{ type: 'command', command, timeout: 10 }, user] },
          { hooks: [{ type: 'command', command: stale }] }
        ],
        showHookOutput: false
      })}\n`
      writeFileSync(settingsPath, settings)
      writeFileSync(target, original)

      expect(droidHookService.getStatus()).toMatchObject({
        state: 'partial',
        managedHooksPresent: true,
        additionalConfigPaths: [target]
      })
      expect(droidHookService.remove()).toMatchObject({
        state: 'not_installed',
        managedHooksPresent: false
      })
      expect(readJson(target)).toEqual({
        Stop: [{ ...group, hooks: [user] }],
        showHookOutput: false
      })
      expect(readFileSync(`${target}.bak`, 'utf-8')).toBe(original)
      expect(readFileSync(settingsPath, 'utf-8')).toBe(settings)
      expect(existsSync(`${settingsPath}.bak`)).toBe(false)
      if (target !== hooksPath) {
        expect(existsSync(hooksPath)).toBe(false)
      }

      const saved = readFileSync(target, 'utf-8')
      droidHookService.remove()
      expect(readFileSync(target, 'utf-8')).toBe(saved)
      expect(readFileSync(`${target}.bak`, 'utf-8')).toBe(original)
    }
  )

  it('keeps every hook in settings.json when hooks.json is absent', () => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: { PreToolUse: USER_GUARD } }))

    expect(droidHookService.install()).toMatchObject({ state: 'installed' })
    expect(existsSync(hooksPath)).toBe(false)
    expect(readJson(settingsPath).hooks).toMatchObject({ PreToolUse: [USER_GUARD[0], {}] })
    expect(managedEvents(effectiveHooks())).toEqual(EVENTS)
  })

  // A hooks.json `[]` hides that settings.json event, so uninstall must not drop it.
  it('keeps an empty hooks.json event the user wrote', () => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: { Stop: USER_STOP } }))
    writeFileSync(hooksPath, JSON.stringify({ Stop: [] }))

    droidHookService.install()
    expect(managedEvents(readJson(hooksPath))).toEqual(['Stop'])
    droidHookService.remove()
    expect(readJson(hooksPath)).toEqual({ Stop: [] })
  })

  // Droid parses hooks.json as JSONC and ignores it on any parse error.
  it.each([
    {
      name: 'JSONC',
      text: '{ // audit\n "Stop": [] }',
      state: 'partial',
      detail: (path: string): string | null =>
        `Managed hook missing for events: Stop; ${path} has comments; Quirky cannot edit it`
    },
    { name: 'malformed', text: '{ "Stop": [', state: 'installed', detail: () => null }
  ])('installs settings.json hooks beside a $name hooks.json', async ({ text, state, detail }) => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: { Stop: USER_STOP } }))
    writeFileSync(hooksPath, text)

    expect(droidHookService.install()).toMatchObject({ state, detail: detail(hooksPath) })
    expect(await droidHookService.installRemote(localDiskSftp(), home)).toMatchObject({
      state,
      detail: detail(`${home}/.factory/hooks.json`)
    })
    expect(readFileSync(hooksPath, 'utf-8')).toBe(text)
    expect(droidHookService.remove()).toMatchObject({ state: 'not_installed' })
    expect(readJson(settingsPath)).toEqual({ hooks: { Stop: USER_STOP } })
  })

  // Droid rejects a hooks.json whose event is not an array, so Quirky must not repair it into use.
  it('leaves a non-array hooks.json event alone', () => {
    writeFileSync(settingsPath, '{}')
    writeFileSync(hooksPath, JSON.stringify({ Stop: null }))

    droidHookService.install()
    expect(readJson(hooksPath)).toEqual({ Stop: null })
  })

  it.each(['local', 'remote'] as const)(
    'installs %s hooks beside non-object hook entries',
    async (target) => {
      const settingsHooks = { Stop: [null, { hooks: [null] }] }
      writeFileSync(settingsPath, JSON.stringify({ hooks: settingsHooks }))
      writeFileSync(hooksPath, JSON.stringify({ PreToolUse: [null] }))

      const status =
        target === 'local'
          ? droidHookService.install()
          : await droidHookService.installRemote(localDiskSftp(), home)

      expect(status).toMatchObject({ state: 'installed' })
      expect(managedEvents(readJson(settingsPath).hooks)).toEqual(EVENTS)
      expect(droidHookService.remove()).toMatchObject({ state: 'not_installed' })
      expect(readJson(settingsPath)).toEqual({ hooks: settingsHooks })
      expect(readJson(hooksPath)).toEqual({ PreToolUse: [null] })
    }
  )

  it('reports hooksDisabled set in hooks.json', () => {
    writeFileSync(settingsPath, '{}')
    writeFileSync(hooksPath, JSON.stringify({ hooksDisabled: true }))

    expect(droidHookService.install()).toMatchObject({
      state: 'partial',
      detail: 'Droid hooks are disabled in Factory settings'
    })
    expect(readJson(hooksPath)).toEqual({ hooksDisabled: true })
  })

  // A directory stands in for any read failure other than a missing file.
  it('installs settings.json hooks when hooks.json cannot be read', async () => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: { Stop: USER_STOP } }))
    mkdirSync(hooksPath)

    expect(droidHookService.install()).toMatchObject({ state: 'installed' })
    expect(await droidHookService.installRemote(localDiskSftp(), home)).toMatchObject({
      state: 'installed',
      configPath: `${home}/.factory/settings.json`
    })
    expect(managedEvents(readJson(settingsPath).hooks)).toEqual(EVENTS)
  })

  // Droid reads the legacy hooks/hooks.json only while hooks.json is absent.
  it('edits the legacy hooks/hooks.json while hooks.json is absent', async () => {
    const legacyPath = join(factoryDir, 'hooks', 'hooks.json')
    mkdirSync(join(factoryDir, 'hooks'))
    writeFileSync(legacyPath, JSON.stringify({ Stop: USER_STOP }))

    expect(droidHookService.install()).toMatchObject({
      state: 'installed',
      additionalConfigPaths: [legacyPath]
    })
    await droidHookService.installRemote(localDiskSftp(), home)
    expect(existsSync(hooksPath)).toBe(false)
    expect(managedEvents(readJson(legacyPath))).toEqual(['Stop'])
    expect(managedEvents(effectiveHooks(legacyPath))).toEqual(EVENTS)
  })

  // STA-17697: remote install must preserve simultaneous user edits to hooks.json and settings.json.
  it('re-merges onto a simultaneous user edit to remote hooks.json instead of overwriting it', async () => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: { PreToolUse: USER_GUARD } }))
    writeFileSync(hooksPath, JSON.stringify({ Stop: USER_STOP }))

    let injected = false
    const racingSftp = localDiskSftp({
      onBeforeWrite: (path) => {
        // Simulate a user saving a new hook in hooks.json right before Quirky publishes its temp file.
        if (!injected && path.startsWith(`${factoryDir}/.`)) {
          injected = true
          writeFileSync(
            hooksPath,
            JSON.stringify({
              Stop: [...USER_STOP, { hooks: [{ type: 'command', command: 'say user-edit' }] }],
              Notification: [{ hooks: [{ type: 'command', command: 'notify-user' }] }]
            })
          )
        }
      }
    })

    const status = await droidHookService.installRemote(racingSftp, home)

    expect(status).toMatchObject({ state: 'installed' })
    const savedHooks = readJson(hooksPath)
    expect(JSON.stringify(savedHooks)).toContain('say user-edit')
    expect(JSON.stringify(savedHooks)).toContain('notify-user')
    expect(managedEvents(savedHooks)).toEqual(['Notification', 'Stop'])
    expect(managedEvents(effectiveHooks())).toEqual(EVENTS)
  })

  it('preserves a user JSONC save that lands during remote install without overwriting it', async () => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: {} }))
    writeFileSync(hooksPath, JSON.stringify({ Stop: USER_STOP }))
    const userJsonc =
      '{ // user comment\n  "Stop": [{ "hooks": [{ "type": "command", "command": "say keep" }] }]\n}\n'

    let injected = false
    const racingSftp = localDiskSftp({
      onBeforeWrite: (path) => {
        if (!injected && path.startsWith(`${factoryDir}/.`)) {
          injected = true
          writeFileSync(hooksPath, userJsonc)
        }
      }
    })

    const status = await droidHookService.installRemote(racingSftp, home)

    expect(status).toMatchObject({
      state: 'partial',
      detail: `Managed hook missing for events: Stop; ${hooksPath} has comments; Quirky cannot edit it`
    })
    expect(readFileSync(hooksPath, 'utf-8')).toBe(userJsonc)
  })

  it('fails cleanly without overwriting when remote hooks.json keeps changing on every attempt', async () => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: {} }))
    writeFileSync(hooksPath, JSON.stringify({ Stop: USER_STOP }))

    let revision = 0
    const racingSftp = localDiskSftp({
      onBeforeWrite: (path) => {
        if (path.startsWith(`${factoryDir}/.`)) {
          revision += 1
          writeFileSync(
            hooksPath,
            JSON.stringify({
              Stop: [{ hooks: [{ type: 'command', command: `user-rev-${revision}` }] }]
            })
          )
        }
      }
    })

    const status = await droidHookService.installRemote(racingSftp, home)

    expect(status).toMatchObject({
      state: 'error',
      configPath: hooksPath,
      detail: `${hooksPath} kept changing while Quirky updated it`
    })
    expect(readJson(hooksPath)).toEqual({
      Stop: [{ hooks: [{ type: 'command', command: `user-rev-${revision}` }] }]
    })
  })

  it('installs managed hooks under an absolute FACTORY_HOME_OVERRIDE', () => {
    const override = join(home, 'factory-home')
    const overrideFactory = join(override, '.factory')
    const overrideSettings = join(overrideFactory, 'settings.json')
    const overrideHooks = join(overrideFactory, 'hooks.json')
    mkdirSync(overrideFactory, { recursive: true })
    writeFileSync(overrideSettings, JSON.stringify({ hooks: { PreToolUse: USER_GUARD } }))
    writeFileSync(overrideHooks, JSON.stringify({ Stop: USER_STOP }))
    vi.stubEnv('FACTORY_HOME_OVERRIDE', override)

    expect(droidHookService.install()).toMatchObject({
      state: 'installed',
      configPath: overrideSettings
    })
    expect(managedEvents(readJson(overrideSettings).hooks)).toEqual(EVENTS)
    expect(managedEvents(readJson(overrideHooks))).toEqual(['Stop'])
    expect(existsSync(settingsPath)).toBe(false)
    expect(existsSync(hooksPath)).toBe(false)
  })

  it('installs into ~/.factory when FACTORY_HOME_OVERRIDE is relative', () => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: { PreToolUse: USER_GUARD } }))
    vi.stubEnv('FACTORY_HOME_OVERRIDE', 'relative/factory')

    expect(droidHookService.install()).toMatchObject({
      state: 'installed',
      configPath: settingsPath
    })
    expect(managedEvents(readJson(settingsPath).hooks)).toEqual(EVENTS)
    expect(existsSync(hooksPath)).toBe(false)
    expect(existsSync(join(process.cwd(), 'relative', 'factory', '.factory'))).toBe(false)
  })
})
