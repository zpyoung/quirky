import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@quirky/process-host'
import {
  QUIRKYD_CLI_ENTRY_FILENAME,
  QUIRKYD_WINDOWS_CLI_LAUNCHER_FILENAME
} from '../../shared/quirkyd-artifacts'
import {
  QUIRKYD_WINDOWS_CLI_LAUNCHER_CONFIG_FILENAME,
  getQuirkydCliLauncherPath,
  prepareQuirkydCliLauncher
} from './quirkyd-cli-launcher'

const roots = vi.hoisted(() => ({ install: '', profile: '' }))
vi.mock('./quirkyd-app-paths', () => ({
  resolveQuirkydInstallRoot: () => roots.install,
  resolveUserDataPath: () => roots.profile
}))

let directory = ''
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-node-cli-'))
  roots.install = join(directory, "server ' slot")
  roots.profile = join(directory, "profile ' data")
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', platformDescriptor)
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

async function writeCli(): Promise<void> {
  const path = join(roots.install, ...QUIRKYD_CLI_ENTRY_FILENAME.split('/'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(
    path,
    'console.log(JSON.stringify({profile:process.env.QUIRKY_USER_DATA_PATH, args:process.argv.slice(2), electron:process.env.ELECTRON_RUN_AS_NODE}))'
  )
}

describe('quirkyd profile CLI launcher', () => {
  it.skipIf(process.platform === 'win32')(
    'launches pinned Node with intact arguments and the execution host profile',
    async () => {
      await writeCli()
      await prepareQuirkydCliLauncher()
      const launcher = getQuirkydCliLauncherPath()
      expect(launcher).toBe(join(roots.profile, 'cli', 'bin', 'quirky'))
      if (!launcher) {
        throw new Error('CLI launcher is missing')
      }
      const args = ['orchestration', 'send', 'a body\nwith "quotes" and $HOME']
      const result = await runProcess({
        program: launcher,
        args,
        env: {
          ...process.env,
          QUIRKY_USER_DATA_PATH: '/another/owner',
          ELECTRON_RUN_AS_NODE: '1',
          NODE_OPTIONS: '--require /missing/inherited/preload'
        },
        timeoutMs: 5000
      })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({ profile: roots.profile, args })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'runs the sibling CLI in embedded Bun interpreter mode with the serving profile',
    async () => {
      vi.spyOn(process, 'versions', 'get').mockReturnValue({ ...process.versions, bun: '1.4.3' })
      vi.spyOn(process, 'argv', 'get').mockReturnValue([
        process.execPath,
        '/$bunfs/root/quirkyd.js'
      ])
      const entry = join(roots.install, ...QUIRKYD_CLI_ENTRY_FILENAME.split('/'))
      await mkdir(dirname(entry), { recursive: true })
      const interpreter = join(roots.install, 'quirkyd')
      const execPath = process.execPath
      await writeFile(
        interpreter,
        `#!/bin/sh\nset -eu\n[ "$1" = --no-env-file ] && [ "$2" = --config=/dev/null ] || exit 2\nshift 2\nexec ${JSON.stringify(execPath)} "$@"\n`,
        { mode: 0o755 }
      )
      vi.spyOn(process, 'execPath', 'get').mockReturnValue(interpreter)
      await writeFile(
        entry,
        'console.log(JSON.stringify([process.env.BUN_BE_BUN, process.env.QUIRKY_USER_DATA_PATH, process.argv[2]]))'
      )
      await prepareQuirkydCliLauncher()
      const launcher = getQuirkydCliLauncherPath()
      if (!launcher) {
        throw new Error('CLI launcher is missing')
      }
      const result = await runProcess({
        program: launcher,
        args: ["a 'quoted' $argument"],
        timeoutMs: 5000
      })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual(['1', roots.profile, "a 'quoted' $argument"])
    }
  )

  it.skipIf(process.platform === 'win32')(
    "passes a person's own Quirky settings through, adding only the profile",
    async () => {
      const path = join(roots.install, ...QUIRKYD_CLI_ENTRY_FILENAME.split('/'))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(
        path,
        "console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('QUIRKY_')))))"
      )
      await prepareQuirkydCliLauncher()
      const result = await runProcess({
        program: getQuirkydCliLauncherPath()!,
        args: ['status'],
        env: {
          PATH: process.env.PATH,
          QUIRKY_ENVIRONMENT: 'other-server',
          QUIRKY_PAIRING_CODE: 'other-pairing'
        },
        timeoutMs: 5000
      })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({
        QUIRKY_USER_DATA_PATH: roots.profile,
        QUIRKY_ENVIRONMENT: 'other-server',
        QUIRKY_PAIRING_CODE: 'other-pairing'
      })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refreshes the launcher when the host switches server slots',
    async () => {
      await writeCli()
      await prepareQuirkydCliLauncher()
      roots.install = join(directory, 'updated server')
      await writeCli()
      await prepareQuirkydCliLauncher()
      const launcher = getQuirkydCliLauncherPath()
      if (!launcher) {
        throw new Error('CLI launcher is missing')
      }
      expect(await readFile(launcher, 'utf8')).toContain(roots.install)
    }
  )

  it('leaves old slots without a CLI usable and clears a previous launcher', async () => {
    await writeCli()
    await prepareQuirkydCliLauncher()
    roots.install = join(directory, 'old server')
    await prepareQuirkydCliLauncher()
    expect(getQuirkydCliLauncherPath()).toBeNull()
  })

  describe('on a Windows host', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    })

    async function writeLauncher(contents: string): Promise<void> {
      const path = join(roots.install, ...QUIRKYD_WINDOWS_CLI_LAUNCHER_FILENAME.split('/'))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, contents)
    }

    const binDir = (): string => join(roots.profile, 'cli', 'bin')
    const readConfig = (): Promise<string> =>
      readFile(join(binDir(), QUIRKYD_WINDOWS_CLI_LAUNCHER_CONFIG_FILENAME), 'utf8')

    it('installs the native launcher and points it at this slot, runtime and profile', async () => {
      await writeCli()
      await writeLauncher('native launcher v1')
      await prepareQuirkydCliLauncher()
      const launcher = getQuirkydCliLauncherPath()
      expect(launcher).toBe(join(binDir(), 'quirky.exe'))
      expect(await readFile(launcher!, 'utf8')).toBe('native launcher v1')
      expect(await readConfig()).toBe(
        [
          `node=${process.execPath}`,
          `cli=${join(roots.install, ...QUIRKYD_CLI_ENTRY_FILENAME.split('/'))}`,
          `user-data=${roots.profile}`,
          ''
        ].join('\n')
      )
      // cmd.exe reparses `%*`, so no batch or PowerShell proxy may shadow the exe.
      expect((await readdir(binDir())).sort()).toEqual(
        [QUIRKYD_WINDOWS_CLI_LAUNCHER_CONFIG_FILENAME, 'quirky.exe'].sort()
      )
    })

    it('refreshes the launcher and its target when the host switches server slots', async () => {
      await writeCli()
      await writeLauncher('native launcher v1')
      await prepareQuirkydCliLauncher()
      roots.install = join(directory, 'updated server')
      await writeCli()
      await writeLauncher('native launcher v2')
      await prepareQuirkydCliLauncher()
      expect(await readFile(join(binDir(), 'quirky.exe'), 'utf8')).toBe('native launcher v2')
      expect(await readConfig()).toContain(`cli=${join(roots.install, 'out', 'cli', 'index.js')}`)
    })

    it('leaves a slot without the native launcher with no quirky command', async () => {
      await writeCli()
      await prepareQuirkydCliLauncher()
      expect(getQuirkydCliLauncherPath()).toBeNull()
    })
  })
})
