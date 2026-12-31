import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { _electron, expect, test, type ElectronApplication } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './helpers/electron-home-isolation'
import { getElectronIsolatedKeychainArgs } from './helpers/electron-launch-args'
import { cleanupE2EDaemons, closeElectronAppForE2E } from './helpers/electron-process-shutdown'
import { getE2ECompletedOnboardingProfile } from './helpers/e2e-completed-onboarding-profile'
import { readPersistedProfileState } from './helpers/persisted-profile-state'

const {
  QUIRKY_RELEASE_INSTALLED_EXECUTABLE: installed,
  QUIRKY_RELEASE_CANDIDATE_ZIP: archive,
  QUIRKY_RELEASE_CANDIDATE_VERSION: candidateVersion,
  QUIRKY_RELEASE_PREVIOUS_VERSION: previousVersion
} = process.env

test('a failed native update leaves the old app usable before the candidate replaces it', async () => {
  if (!installed || !archive || !candidateVersion || !previousVersion) {
    test.skip(true, 'Requires the signed macOS release assets')
    return
  }
  test.setTimeout(12 * 60_000)
  const executable = installed
  const updateArchive = archive
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-release-upgrade-')))
  const plist = join(dirname(executable), '..', 'Info.plist')
  const version = () =>
    execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleShortVersionString', plist], {
      encoding: 'utf8'
    }).trim()
  const profile = getE2ECompletedOnboardingProfile()
  await writeFile(join(directory, 'quirky-data.json'), JSON.stringify(profile))
  const cleanEnv = { ...process.env }
  delete cleanEnv.ELECTRON_RUN_AS_NODE
  const isolation = createElectronHomeIsolation({
    inheritedEnv: cleanEnv,
    launchEnv: { QUIRKY_BACKGROUND_LAUNCH: '1', QUIRKY_E2E_HEADLESS: '1' },
    extraEnv: {},
    userDataDir: directory
  })
  const length = (await stat(updateArchive)).size
  let broken = true
  let failedDownloads = 0
  let origin = ''
  const server = createServer((request, response) => {
    if (request.url === '/feed') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ url: `${origin}/candidate.zip` }))
    } else if (request.url === '/candidate.zip' && broken) {
      failedDownloads += 1
      response.writeHead(503).end('update download interrupted')
    } else if (request.url === '/candidate.zip') {
      response.writeHead(200, { 'content-type': 'application/zip', 'content-length': length })
      const download = createReadStream(updateArchive)
      download.on('error', (error) => response.destroy(error))
      response.on('close', () => download.destroy())
      download.pipe(response)
    } else {
      response.writeHead(404).end()
    }
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Native updater feed did not bind a TCP socket')
  }
  origin = `http://127.0.0.1:${address.port}`
  let app: ElectronApplication | undefined
  let nativeRelaunchPending = false
  function installedProcesses() {
    return execFileSync('/bin/ps', ['-ax', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8' })
      .split('\n')
      .flatMap((line) => {
        const match = /^\s*(\d+)\s+(.+)$/.exec(line)
        if (!match) {
          return []
        }
        const [, pid, command] = match
        return command === executable || command.startsWith(`${executable} `) ? [Number(pid)] : []
      })
  }
  async function stopRelaunchedApp() {
    await expect.poll(installedProcesses, { timeout: 40_000 }).not.toEqual([])
    for (const pid of installedProcesses()) {
      process.kill(pid, 'SIGTERM')
    }
    await expect.poll(installedProcesses).toEqual([])
    nativeRelaunchPending = false
  }
  async function launch(expectedVersion: string) {
    app = await _electron.launch({
      executablePath: executable,
      args: [...getElectronIsolatedKeychainArgs(), `--user-data-dir=${directory}`],
      env: isolation.env
    })
    const info = await app.evaluate(({ app: electron }) => ({
      version: electron.getVersion(),
      home: electron.getPath('home'),
      profile: electron.getPath('userData')
    }))
    expect(info.version).toBe(expectedVersion)
    expect(info.profile).toBe(directory)
    assertElectronResolvedIsolatedHome(info.home, isolation)
    const page = await app.firstWindow({ timeout: 120_000 })
    await page.waitForFunction(() => typeof window.api?.settings?.get === 'function')
    return page
  }
  async function checkUpdate(electron: ElectronApplication) {
    return electron.evaluate(({ autoUpdater }, url) => {
      return new Promise<string>((resolve, reject) => {
        const finish = (result: string) => {
          clearTimeout(timer)
          autoUpdater.removeListener('error', failed)
          autoUpdater.removeListener('update-downloaded', downloaded)
          autoUpdater.removeListener('update-not-available', unavailable)
          resolve(result)
        }
        const failed = () => finish('error')
        const downloaded = () => finish('downloaded')
        const unavailable = () => finish('no update')
        const timer = setTimeout(() => reject(new Error('Native updater did not finish')), 180_000)
        autoUpdater.once('error', failed)
        autoUpdater.once('update-downloaded', downloaded)
        autoUpdater.once('update-not-available', unavailable)
        autoUpdater.setFeedURL({ url })
        autoUpdater.checkForUpdates()
      })
    }, `${origin}/feed`)
  }
  try {
    const first = await launch(previousVersion)
    const saved = await first.evaluate(() => window.api.settings.set({ terminalFontSize: 19 }))
    expect(saved).toMatchObject({ terminalFontSize: 19 })
    // The settings IPC returns before the debounced profile write commits.
    await expect
      .poll(() => readPersistedProfileState(directory).settings, {
        timeout: 30_000,
        message: 'The installed release did not persist the setting before the update'
      })
      .toMatchObject({ terminalFontSize: 19 })
    expect(await checkUpdate(app!)).toBe('error')
    expect(failedDownloads).toBeGreaterThan(0)
    await closeElectronAppForE2E(app!, { cleanupDaemonsForUserDataDir: directory })
    app = undefined
    expect(version()).toBe(previousVersion)

    const recovered = await launch(previousVersion)
    expect(await recovered.evaluate(() => window.api.settings.get())).toMatchObject({
      terminalFontSize: 19
    })
    broken = false
    expect(await checkUpdate(app!)).toBe('downloaded')
    const exited = once(app!.process(), 'exit')
    await app!.evaluate(({ autoUpdater }) => {
      setTimeout(() => autoUpdater.quitAndInstall(), 200)
    })
    nativeRelaunchPending = true
    await exited
    app = undefined
    await expect.poll(version, { timeout: 120_000 }).toBe(candidateVersion)
    // ShipIt also reopens the app via Launch Services, outside Playwright's disposable profile.
    await stopRelaunchedApp()
    await cleanupE2EDaemons(directory)
    execFileSync('codesign', ['--verify', '--deep', '--strict', join(dirname(executable), '../..')])
    const upgraded = await launch(candidateVersion)
    expect(await upgraded.evaluate(() => window.api.settings.get())).toMatchObject({
      terminalFontSize: 19
    })
  } finally {
    try {
      if (app) {
        await closeElectronAppForE2E(app, { cleanupDaemonsForUserDataDir: directory })
      }
      if (nativeRelaunchPending) {
        for (const pid of installedProcesses()) {
          process.kill(pid, 'SIGTERM')
        }
      }
    } finally {
      const closed = once(server, 'close')
      server.closeAllConnections()
      server.close()
      await closed
      await rm(directory, { recursive: true, force: true })
    }
  }
})
