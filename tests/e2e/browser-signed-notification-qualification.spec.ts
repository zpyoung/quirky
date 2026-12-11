import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { _electron, expect, test, type ElectronApplication } from '@stablyai/playwright-test'
import { z } from 'zod'
import { BACKGROUND_OPEN_ARG } from '../../src/shared/background-open-argv'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../src/shared/single-instance-exit-code'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './helpers/electron-home-isolation'
import { closeElectronAppForE2E } from './helpers/electron-process-shutdown'
import { getE2ECompletedOnboardingProfile } from './helpers/e2e-completed-onboarding-profile'

const executablePath = process.env.QUIRKY_SIGNED_NOTIFICATION_EXECUTABLE
const run = promisify(execFile)
const Authorization = z.object({
  authorization: z.enum(['authorized', 'provisional', 'ephemeral', 'denied', 'notDetermined']),
  alert: z.enum(['enabled', 'disabled', 'not-supported'])
})

test.skip(
  process.platform !== 'darwin' || !executablePath,
  'Requires macOS signed notification qualification'
)

test('queries signed notification authorization across an isolated hidden startup', async () => {
  if (!executablePath) {
    throw new Error('Missing signed macOS executable')
  }
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-signed-notifications-')))
  const isolation = createElectronHomeIsolation({
    inheritedEnv: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG },
    launchEnv: {
      QUIRKY_BACKGROUND_LAUNCH: '1',
      QUIRKY_E2E_HEADLESS: '1',
      QUIRKY_TELEMETRY_DISABLED: '1'
    },
    extraEnv: {},
    userDataDir: directory
  })
  delete isolation.env.ELECTRON_RUN_AS_NODE
  const statusHelper = join(dirname(executablePath), 'quirky-notification-status')
  const readStatus = async () =>
    Authorization.parse(
      JSON.parse(
        (
          await run(statusHelper, [], {
            env: isolation.env,
            timeout: 5_000
          })
        ).stdout
      )
    )
  let electron: ElectronApplication | undefined
  try {
    await writeFile(
      join(directory, 'quirky-data.json'),
      JSON.stringify(getE2ECompletedOnboardingProfile())
    )
    const initial = await readStatus()
    electron = await _electron.launch({
      executablePath,
      args: ['--serve', '--serve-no-pairing'],
      env: isolation.env
    })
    const runtime = await electron.evaluate(({ app, BrowserWindow }) => ({
      packaged: app.isPackaged,
      userData: app.getPath('userData'),
      home: app.getPath('home'),
      focused: BrowserWindow.getFocusedWindow() !== null,
      windows: BrowserWindow.getAllWindows().length
    }))
    expect(runtime).toMatchObject({ packaged: true, focused: false, windows: 0 })
    expect(await realpath(runtime.userData)).toBe(directory)
    assertElectronResolvedIsolatedHome(runtime.home, isolation)
    await electron.evaluate(({ app }) => {
      const reveals: string[] = []
      Reflect.set(app, 'notificationQualificationReveals', reveals)
      app.on('did-become-active', () => reveals.push('app activation'))
      app.on('browser-window-created', (_event, window) => {
        window.on('show', () => reveals.push('show'))
        window.on('focus', () => reveals.push('focus'))
      })
    })

    const backgroundOpen = await run(executablePath, [BACKGROUND_OPEN_ARG], {
      env: isolation.env,
      timeout: 20_000
    }).then(
      () => 0,
      (error: unknown) => {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          typeof error.code === 'number'
        ) {
          return error.code
        }
        throw error
      }
    )
    expect(backgroundOpen).toBe(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
    const page = await electron.firstWindow({ timeout: 30_000 })
    await page.waitForFunction(
      () => typeof window.api?.browser?.sessionCreateProfile === 'function'
    )
    expect(
      await electron.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          visible: window.isVisible(),
          focused: window.isFocused()
        }))
      )
    ).toEqual([{ visible: false, focused: false }])
    expect(await readStatus()).toEqual(initial)
    expect(
      await electron.evaluate(({ app }) => Reflect.get(app, 'notificationQualificationReveals'))
    ).toEqual([])
    console.log(
      `signed notification authorization: ${initial.authorization}; no native delivery or user action attempted`
    )
  } finally {
    try {
      if (electron) {
        await closeElectronAppForE2E(electron)
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
})
