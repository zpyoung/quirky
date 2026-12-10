import { runProcess } from '@quirky/process-host'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { build } from 'vite'
import { resolveElectronProbeLaunch } from './electron-probe-display-launch'

it("protects POST results using Chromium's own history entries", async () => {
  const root = mkdtempSync(join(tmpdir(), 'quirky-form-history-'))
  try {
    await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        lib: {
          entry: join(__dirname, 'browser-page-state-form-data-electron-fixture.ts'),
          formats: ['cjs'],
          fileName: () => 'main.cjs'
        },
        outDir: root,
        emptyOutDir: false,
        target: 'node22',
        rollupOptions: { external: ['electron', /^node:/] }
      }
    })
    const electronBinary: unknown = createRequire(import.meta.url)('electron')
    if (typeof electronBinary !== 'string') {
      throw new Error('Missing Electron executable')
    }
    const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = process.env
    const { executable, args } = resolveElectronProbeLaunch({
      electronBinary,
      electronArgs: [join(root, 'main.cjs'), `--user-data-dir=${join(root, 'profile')}`],
      platform: process.platform,
      display: env.DISPLAY
    })
    const result = await runProcess({
      program: executable,
      args,
      env: { ...env, QUIRKY_BACKGROUND_LAUNCH: '1' },
      timeoutMs: 20_000,
      detached: true,
      maxOutputBytes: 64 * 1024
    })
    expect(result.timedOut, result.stdout + result.stderr).toBe(false)
    expect(result.code, result.stdout + result.stderr).toBe(0)
    const evidence = result.stdout
      .split('\n')
      .find((line) => line.startsWith('FORM_HISTORY_RESULT:'))
    expect(evidence).toBeDefined()
    expect(JSON.parse(evidence?.slice('FORM_HISTORY_RESULT:'.length) ?? 'null')).toEqual({
      plain: 'none',
      post: 'form-data',
      seeOther: 'none',
      temporary: 'form-data',
      multipart: 'form-data',
      afterReplace: 'none',
      discardBlock: 'form-data',
      savedSelect: { savesType: true, formData: 'none' }
    })
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 45_000)
