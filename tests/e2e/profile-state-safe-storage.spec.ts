import { expect, test } from '@stablyai/playwright-test'
import { runProcess } from '@quirky/process-host'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { resolveElectronProbeLaunch } from '../../src/main/browser/electron-probe-display-launch'
import { createElectronHomeIsolation } from './helpers/electron-home-isolation'
import { getElectronIsolatedKeychainArgs } from './helpers/electron-launch-args'

test('retains ciphertext across acknowledged writes and restores exact history from encrypted backups', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quirky-profile-safe-storage-'))
  try {
    const fixtureDirectory = resolve('tests/e2e/fixtures')
    const entry = join(root, 'profile-safe-storage.cjs')
    await build({
      entryPoints: [join(fixtureDirectory, 'profile-state-safe-storage-main.ts')],
      outfile: entry,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['node-pty', '@parcel/watcher', 'fsevents', 'cpu-features'],
      plugins: [
        {
          name: 'isolated-electron-key-provider',
          setup(builder) {
            builder.onResolve({ filter: /^electron$/ }, ({ importer }) => {
              if (basename(importer) === 'safe-storage-availability.ts') {
                return { path: join(fixtureDirectory, 'profile-state-safe-storage-provider.ts') }
              }
              return { path: 'electron', external: true }
            })
          }
        }
      ]
    })

    const electronBinary: unknown = createRequire(resolve('package.json'))('electron')
    if (typeof electronBinary !== 'string') {
      throw new Error('Electron executable is unavailable')
    }
    const launch = resolveElectronProbeLaunch({
      electronBinary,
      electronArgs: [...getElectronIsolatedKeychainArgs(), entry, root, resolve('out/main')],
      platform: process.platform,
      display: process.env.DISPLAY
    })
    const { env } = createElectronHomeIsolation({
      inheritedEnv: {
        PATH: process.env.PATH,
        DISPLAY: process.env.DISPLAY,
        XAUTHORITY: process.env.XAUTHORITY
      },
      launchEnv: { QUIRKY_BACKGROUND_LAUNCH: '1', NODE_PATH: resolve('node_modules') },
      extraEnv: {},
      userDataDir: root
    })
    const result = await runProcess({
      program: launch.executable,
      args: launch.args,
      env,
      timeoutMs: 30_000
    })
    expect(result.timedOut, result.stderr).toBe(false)
    expect(result.code, result.stderr).toBe(0)
    expect(result.stderr).toContain('secret decryption failed; retaining the protected value')
    expect(result.stderr).not.toContain('fixture native-provider detail must not enter logs')
    expect(result.stderr).not.toContain('sync-era-import.invalid')
    expect(result.stderr).not.toContain('async-era-import.invalid')
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
