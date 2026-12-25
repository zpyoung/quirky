import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KimiHookService } from './hook-service'
import { KIMI_HOOK_EVENTS } from './kimi-hook-config-toml'

// Why: getSharedManagedScriptPath() writes the managed script under
// homedir()/.quirky, and getKimiHome() honors KIMI_CODE_HOME. Point both at a
// temp dir so the local install/remove cycle never touches the real ~/.quirky or
// ~/.kimi-code.
let home: string
let originalHome: string | undefined
let originalKimiHome: string | undefined

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'quirky-kimi-hook-'))
  originalHome = process.env.HOME
  originalKimiHome = process.env.KIMI_CODE_HOME
  process.env.HOME = home
  process.env.KIMI_CODE_HOME = join(home, '.kimi-code')
})

afterEach(() => {
  if (originalHome === undefined) {
    delete process.env.HOME
  } else {
    process.env.HOME = originalHome
  }
  if (originalKimiHome === undefined) {
    delete process.env.KIMI_CODE_HOME
  } else {
    process.env.KIMI_CODE_HOME = originalKimiHome
  }
  rmSync(home, { recursive: true, force: true })
})

const configPath = (): string => join(home, '.kimi-code', 'config.toml')
const scriptPath = (fileName = 'kimi-hook.sh'): string =>
  join(home, '.quirky', 'agent-hooks', fileName)

describe('KimiHookService', () => {
  it('reports not_installed before install', () => {
    expect(new KimiHookService().getStatus().state).toBe('not_installed')
  })

  it('installs the managed hooks block and the managed script', () => {
    const status = new KimiHookService().install()
    expect(status.state).toBe('installed')
    expect(status.managedHooksPresent).toBe(true)

    const config = readFileSync(configPath(), 'utf-8')
    for (const event of KIMI_HOOK_EVENTS) {
      expect(config).toContain(`event = "${event}"`)
    }
    // The managed script must exist and POST to the Kimi hook endpoint.
    const script = readFileSync(scriptPath(), 'utf-8')
    expect(script).toContain('/hook/kimi')
    // Why: payload is piped to curl via stdin (`payload@-`) so it never lands
    // on the curl command line (EDR oversized-command-line false positive).
    expect(script).toContain('printf \'%s\' "$payload" | curl')
    expect(script).toContain('--data-urlencode "payload@-"')
    expect(script).not.toContain('--data-urlencode "payload=${payload}"')
    // The command Kimi runs points at the managed script via sh.
    expect(config).toContain('agent-hooks/kimi-hook.sh')
  })

  it('keeps user config when installing, then restores it on remove', () => {
    const dir = join(home, '.kimi-code')
    mkdirSync(dir, { recursive: true })
    // Pre-existing user config with their own provider.
    const userConfig =
      'default_model = "kimi-k2.6"\n\n[providers."mine"]\ntype = "openai"\napi_key = "sk-secret"\n'
    writeFileSync(configPath(), userConfig)

    const service = new KimiHookService()
    expect(service.install().state).toBe('installed')

    const installed = readFileSync(configPath(), 'utf-8')
    expect(installed).toContain('api_key = "sk-secret"')
    expect(installed).toContain('default_model = "kimi-k2.6"')

    // Reinstall must not duplicate the managed block.
    service.install()
    const reinstalled = readFileSync(configPath(), 'utf-8')
    expect((reinstalled.match(/quirky-managed-kimi-hooks \(/g) ?? []).length).toBe(1)

    const removed = service.remove()
    expect(removed.state).toBe('not_installed')
    const afterRemove = readFileSync(configPath(), 'utf-8')
    expect(afterRemove).toBe(userConfig)
  })

  it('preserves an existing config mode while installing and removing hooks', () => {
    mkdirSync(join(home, '.kimi-code'), { recursive: true })
    writeFileSync(configPath(), 'api_key = "sk-secret"\n')
    const existingMode = 0o640
    chmodSync(configPath(), existingMode)

    const service = new KimiHookService()
    const originalUmask = process.umask(0o077)
    try {
      service.install()
      expect(statSync(configPath()).mode & 0o777).toBe(existingMode)
      expect(statSync(`${configPath()}.bak`).mode & 0o777).toBe(existingMode)
      expect(readdirSync(join(home, '.kimi-code')).filter((name) => name.endsWith('.tmp'))).toEqual(
        []
      )

      service.remove()
      expect(statSync(configPath()).mode & 0o777).toBe(existingMode)
    } finally {
      process.umask(originalUmask)
    }
  })

  it('installs and removes through a symlinked config without replacing the link', () => {
    const target = join(home, 'dotfiles', 'kimi.toml')
    const userConfig = 'default_model = "kimi-k2.6"\n'
    mkdirSync(join(home, 'dotfiles'))
    mkdirSync(join(home, '.kimi-code'))
    writeFileSync(target, userConfig)
    symlinkSync(target, configPath())

    const service = new KimiHookService()
    expect(service.install()).toMatchObject({ state: 'installed', configPath: configPath() })
    expect(lstatSync(configPath()).isSymbolicLink()).toBe(true)
    const installed = readFileSync(target, 'utf-8')
    expect(installed).toContain(userConfig)
    expect(installed).toContain('agent-hooks/kimi-hook.sh')

    expect(service.remove().state).toBe('not_installed')
    expect(lstatSync(configPath()).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf-8')).toBe(userConfig)
  })

  it('refuses a dangling config symlink without writing anything', () => {
    const target = join(home, 'unmounted', 'kimi.toml')
    mkdirSync(join(home, '.kimi-code'))
    symlinkSync(target, configPath())

    const service = new KimiHookService()
    for (const status of [service.install(), service.remove()]) {
      expect(status).toMatchObject({ state: 'error', configPath: configPath() })
    }
    expect(lstatSync(configPath()).isSymbolicLink()).toBe(true)
    expect(readdirSync(join(home, '.kimi-code'))).toEqual(['config.toml'])
    expect(existsSync(scriptPath())).toBe(false)
  })

  it('creates a new config with an owner-only mode', () => {
    const originalUmask = process.umask(0o022)
    try {
      new KimiHookService().install()

      expect(statSync(configPath()).mode & 0o777).toBe(0o600)
    } finally {
      process.umask(originalUmask)
    }
  })
})
