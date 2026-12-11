import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@stablyai/playwright-test'
import { runProcess } from '@quirky/process-host'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { SourceMap } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_OPEN_ARG } from '../../src/shared/background-open-argv'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../src/shared/single-instance-exit-code'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './helpers/electron-home-isolation'
import { closeElectronAppForE2E } from './helpers/electron-process-shutdown'
import { getE2ECompletedOnboardingProfile } from './helpers/e2e-completed-onboarding-profile'

const executablePath = process.env.QUIRKY_MAC_PACKAGED_EXECUTABLE
const diagnosticMarker = 'main-thread-hang.json'
const sampleName = `${diagnosticMarker}.sample.txt`
test.skip(
  process.platform !== 'darwin' || !executablePath,
  'Requires the dedicated macOS packaged startup runner.'
)

async function withPackagedApp(
  exercise: (fixture: {
    electron: ElectronApplication
    directory: string
    openHiddenWindow: () => Promise<Page>
  }) => Promise<void>
): Promise<void> {
  if (!executablePath || !existsSync(executablePath)) {
    throw new Error('The packaged app executable is unavailable')
  }
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-packaged-startup-')))
  let electron: ElectronApplication | undefined
  try {
    writeFileSync(
      join(directory, 'quirky-data.json'),
      JSON.stringify(getE2ECompletedOnboardingProfile())
    )
    const isolation = createElectronHomeIsolation({
      inheritedEnv: process.env,
      launchEnv: {
        // Local diagnostics stay on the isolated runner and are not uploaded.
        CI: '',
        GITHUB_ACTIONS: '',
        QUIRKY_BACKGROUND_LAUNCH: '1',
        QUIRKY_E2E_HEADLESS: '1',
        QUIRKY_HANG_WATCHDOG_TIMEOUT_MS: '6000',
        QUIRKY_HANG_WATCHDOG_CHECK_INTERVAL_MS: '250'
      },
      extraEnv: {},
      userDataDir: directory
    })
    delete isolation.env.ELECTRON_RUN_AS_NODE
    const app = await _electron.launch({
      executablePath,
      args: ['--serve', '--serve-no-pairing'],
      env: isolation.env
    })
    electron = app
    const runtime = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged,
      userData: app.getPath('userData'),
      home: app.getPath('home')
    }))
    expect(runtime.packaged).toBe(true)
    expect(realpathSync(runtime.userData)).toBe(directory)
    assertElectronResolvedIsolatedHome(runtime.home, isolation)
    await app.evaluate(({ app: electronApp }) => {
      electronApp.on('browser-window-created', (_event, win) => {
        const origins: string[] = []
        const evidence = { origins, reveals: 0 }
        Reflect.set(win, 'packagedStartupEvidence', evidence)
        win.on('show', () => {
          evidence.reveals++
        })
        win.on('focus', () => {
          evidence.reveals++
        })
        win.on('newListener', (event: string | symbol) => {
          if (event === 'closed') {
            const origin = new Error('BrowserWindow closed listener registration').stack
              ?.split('\n')
              .find((line) => line.includes('app.asar/'))
            if (origin) {
              evidence.origins.push(
                origin
                  .replace(/\([^)]*app\.asar\//, '(')
                  .replace(/^.*app\.asar\//, '')
                  .trim()
              )
            }
          }
        })
      })
    })
    await exercise({
      electron: app,
      directory,
      async openHiddenWindow() {
        const result = await runProcess({
          program: executablePath,
          args: [BACKGROUND_OPEN_ARG],
          env: isolation.env,
          timeoutMs: 20_000
        })
        expect(result.code).toBe(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
        const page = await app.firstWindow({ timeout: 30_000 })
        await page.waitForFunction(
          () => typeof window.api?.crashReports?.getLatestReport === 'function'
        )
        return page
      }
    })
  } finally {
    try {
      if (electron) {
        await closeElectronAppForE2E(electron, { cleanupDaemonsForUserDataDir: directory })
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
}

test('retains one native sample for a packaged stall without revealing a window or copying raw stacks', async () => {
  await withPackagedApp(async ({ electron, directory, openHiddenWindow }) => {
    const page = await openHiddenWindow()
    const startedAt = Date.now()
    const size = await electron.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()
      if (contents.length !== 1 || contents.some((win) => win.isVisible() || win.isFocused())) {
        throw new Error('The packaged freeze check needs one hidden window')
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000)
      return contents.length
    })
    expect(size).toBe(1)
    const markerPath = join(directory, diagnosticMarker)
    const samplePath = join(directory, sampleName)
    await expect
      .poll(() => {
        if (!existsSync(markerPath) || !existsSync(samplePath)) {
          return false
        }
        return readFileSync(markerPath, 'utf8').includes('"selfRecovered":true')
      })
      .toBe(true)
    expect(readdirSync(directory).filter((name) => name.startsWith(sampleName))).toEqual([
      sampleName
    ])
    expect(statSync(samplePath).mode & 0o777).toBe(0o600)
    expect(statSync(samplePath).mtimeMs).toBeGreaterThanOrEqual(startedAt)
    expect(/Call graph:/.test(readFileSync(samplePath, 'utf8'))).toBe(true)

    const copied = await page.evaluate(async () => {
      const result = await window.api.crashReports.recordRendererError({
        boundaryId: 'packaged-freeze-evidence',
        surface: 'app-root',
        errorName: 'Error',
        errorMessage: 'Packaged freeze evidence fixture'
      })
      if (!result.ok || !result.report) {
        throw new Error('Could not collect packaged diagnostics')
      }
      return window.api.crashReports.copyLatestDiagnostics({ reportId: result.report.id })
    })
    expect(copied.ok).toBe(true)
    const diagnostics = await electron.evaluate(async ({ BrowserWindow, clipboard }) => {
      const text = await clipboard.readText()
      return {
        includesReport: text.includes('Packaged freeze evidence fixture'),
        includesRawSample:
          /Call graph:|Analysis of sampling|main-thread-hang\.json\.sample\.txt/.test(text),
        visibleWindows: BrowserWindow.getAllWindows().filter(
          (win) => win.isVisible() || win.isFocused()
        ).length,
        reveals: BrowserWindow.getAllWindows().reduce(
          (count, win) => count + Number(Reflect.get(win, 'packagedStartupEvidence')?.reveals ?? 0),
          0
        )
      }
    })
    expect(diagnostics).toEqual({
      includesReport: true,
      includesRawSample: false,
      visibleWindows: 0,
      reveals: 0
    })
  })
})

function describeClosedListenerOwners(origins: readonly string[]): string[] {
  const maps = new Map<string, SourceMap>()
  return origins.map((origin) => {
    const match = /(out\/main\/[\w/-]+\.js):(\d+):(\d+)\)?$/.exec(origin)
    if (!match) {
      throw new Error(`Missing packaged bundle location for ${origin}`)
    }
    const [, file, line, column] = match
    let map = maps.get(file)
    if (!map) {
      map = new SourceMap(JSON.parse(readFileSync(`${file}.map`, 'utf8')))
      maps.set(file, map)
    }
    const source = map.findEntry(Number(line) - 1, Number(column) - 1)
    if (!('originalSource' in source)) {
      throw new Error(`Could not map the closed listener at ${file}:${line}:${column}`)
    }
    return `${source.originalSource.replace(/^.*\/src\//, 'src/')}:${source.originalLine + 1}`
  })
}

test('attributes startup closed listeners and does not accumulate them on recreation', async () => {
  await withPackagedApp(async ({ electron, openHiddenWindow }) => {
    const counts: { listeners: number; origins: string[] }[] = []
    for (let index = 0; index < 3; index++) {
      await openHiddenWindow()
      const evidence = await electron.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed())
        if (!win || win.isVisible()) {
          throw new Error('Expected a hidden desktop window')
        }
        const listeners = win.listenerCount('closed')
        const probe: unknown = Reflect.get(win, 'packagedStartupEvidence')
        const origins =
          probe && typeof probe === 'object' && 'origins' in probe && Array.isArray(probe.origins)
            ? probe.origins.filter((origin): origin is string => typeof origin === 'string').sort()
            : []
        win.destroy()
        return { listeners, origins }
      })
      counts.push(evidence)
    }
    expect(counts[0]?.listeners).toBeGreaterThan(0)
    expect(counts[0]?.origins.length).toBeGreaterThan(0)
    console.log('Packaged BrowserWindow closed-listener registrations:', {
      listeners: counts[0]?.listeners,
      owners: describeClosedListenerOwners(counts[0]?.origins ?? [])
    })
    expect(counts.slice(1)).toEqual([counts[0], counts[0]])
  })
})
