import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import type {} from '../../../src/preload/api-types'
import { launchElectronWithoutFocusEmulation } from './electron-without-focus-emulation'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './electron-home-isolation'
import { getElectronIsolatedKeychainArgs } from './electron-launch-args'
import { closeElectronAppForE2E } from './electron-process-shutdown'
import type { RuntimeDesktopPairingOffer } from './paired-electron-client'
import { expect } from './quirky-app'

export type PairedBrowserDialogViewer = {
  page: Page
  environmentId: string
  dispose: () => Promise<void>
}

export function assertOnlyLoopbackListeners(pid: number | undefined): void {
  if (!pid) {
    throw new Error('The isolated serve process did not start')
  }
  const listeners = execFileSync(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
    { encoding: 'utf8' }
  )
    .split('\n')
    .filter((line) => line.startsWith('n'))
  expect(listeners.length).toBeGreaterThanOrEqual(2)
  expect(listeners.filter((line) => !/^n(?:127\.0\.0\.1|\[::1\]):\d+$/.test(line))).toEqual([])
}

// Run the shipped web viewer without starting a second Quirky runtime or attaching CDP to the guest.
export async function launchPairedBrowserDialogViewer(
  offer: RuntimeDesktopPairingOffer
): Promise<PairedBrowserDialogViewer> {
  if (!offer.webClientUrl) {
    throw new Error('The isolated fixture did not provide a web viewer URL')
  }
  const directory = mkdtempSync(join(tmpdir(), 'quirky-e2e-dialog-viewer-'))
  const entry = join(directory, 'viewer.cjs')
  const { ELECTRON_RUN_AS_NODE: _unused, ...inheritedEnv } = process.env
  void _unused
  const isolation = createElectronHomeIsolation({
    inheritedEnv,
    launchEnv: {},
    extraEnv: {},
    userDataDir: directory
  })
  writeFileSync(
    entry,
    `const { app, BrowserWindow } = require('electron')
app.setPath('home', process.env.QUIRKY_E2E_HOME_DIR)
app.setPath('userData', process.env.QUIRKY_E2E_USER_DATA_DIR)
app.whenReady().then(() => {
  const viewer = new BrowserWindow({
    show: false, width: 1440, height: 900,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  return viewer.loadURL('about:blank')
})`
  )
  try {
    const app = await launchElectronWithoutFocusEmulation({
      args: [...getElectronIsolatedKeychainArgs(), entry],
      env: { ...isolation.env, NODE_ENV: 'development' }
    })
    const dispose = async () => {
      try {
        await closeElectronAppForE2E(app)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    }
    try {
      const page = await app.firstWindow({ timeout: 30_000 })
      assertElectronResolvedIsolatedHome(
        await app.evaluate(({ app }) => app.getPath('home')),
        isolation
      )
      // Pairing is passed to the actual client from the one synthetic startup offer.
      await page.goto(offer.webClientUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      const readEnvironmentId = () =>
        page.evaluate(async () => (await window.api?.runtimeEnvironments.list())?.[0]?.id)
      await expect.poll(readEnvironmentId, { timeout: 25_000 }).toBeTruthy()
      const environmentId = await readEnvironmentId()
      if (!environmentId) {
        throw new Error('The paired web viewer did not receive its fixture environment')
      }
      return { page, environmentId, dispose }
    } catch (error) {
      await dispose()
      throw error
    }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
}
