import assert from 'node:assert/strict'
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, extname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const LAUNCHES_PER_MODE = 10
const LAUNCH_TIMEOUT_MS = 25_000
const PROBE_TIMEOUT_MS = 15_000
const IDLE_MS = 1_000
const BOARD_TRIGGER = '[data-workspace-board-trigger]'

function executable(key) {
  assert(process.env[key], `${key} must point to a packaged Quirky executable`)
  const executablePath = realpathSync(process.env[key])
  assert(statSync(executablePath).isFile(), `${key} is not a file`)
  accessSync(executablePath, constants.X_OK)
  const appAsar = join(dirname(dirname(executablePath)), 'Resources', 'app.asar')
  assert(statSync(appAsar).isFile(), `${key} has no packaged app.asar`)
  return { executablePath, appAsar }
}

async function loadFixtures() {
  // The E2E helpers use extensionless TS imports; Node otherwise requires extensions.
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.endsWith('.ts') && specifier.startsWith('.') && !extname(specifier)) {
        const url = new URL(`${specifier}.ts`, context.parentURL)
        if (existsSync(url)) {
          return nextResolve(url.href, context)
        }
      }
      return nextResolve(specifier, context)
    }
  })
  try {
    const [{ _electron }, profile, isolation, args, shutdown] = await Promise.all([
      import('@stablyai/playwright-test'),
      import('../../tests/e2e/helpers/e2e-completed-onboarding-profile.ts'),
      import('../../tests/e2e/helpers/electron-home-isolation.ts'),
      import('../../tests/e2e/helpers/electron-launch-args.ts'),
      import('../../tests/e2e/helpers/electron-process-shutdown.ts')
    ])
    return { electron: _electron, ...profile, ...isolation, ...args, ...shutdown }
  } finally {
    hooks.deregister()
  }
}

function errorDetail(error) {
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

async function measureLaunch(fixtures, mode, profile, sample) {
  // Keep the isolated app's Unix sockets within the macOS path limit.
  const userDataDir = realpathSync(mkdtempSync('/tmp/quirky-module-'))
  const entry = join(
    mode.appAsar,
    'out',
    'renderer',
    mode.enabled ? 'local-index.html' : 'index.html'
  )
  let app
  let child
  let failure
  let probeDeadline
  let started
  let closing = false
  let stage = 'profile'
  const elapsed = () => performance.now() - started
  const log = (source, detail) => sample.diagnostics.push({ atMs: elapsed(), source, detail })
  const fault = Promise.withResolvers()
  const observe = (operation) =>
    Promise.race([
      operation,
      fault.promise.then((error) => {
        throw error
      })
    ])
  const fail = (source, detail) => {
    if (!closing) {
      log(source, detail)
      fault.resolve(new Error(`${source}: ${detail}`))
    }
  }

  try {
    writeFileSync(join(userDataDir, 'quirky-data.json'), profile)
    const isolation = fixtures.createElectronHomeIsolation({
      // Do not inherit developer, workspace or credential settings.
      inheritedEnv: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, CI: process.env.CI },
      launchEnv: {
        QUIRKY_BACKGROUND_LAUNCH: '1',
        QUIRKY_E2E_HEADLESS: '1',
        QUIRKY_TELEMETRY_DISABLED: '1'
      },
      extraEnv: {},
      userDataDir
    })
    const args = [
      ...fixtures.getElectronIsolatedKeychainArgs(),
      '-ApplePersistenceIgnoreState',
      'YES'
    ]
    if (mode.enabled) {
      args.push('--local-modules')
    }

    stage = 'launch'
    started = performance.now()
    app = await fixtures.electron.launch({
      executablePath: mode.executablePath,
      timeout: LAUNCH_TIMEOUT_MS,
      args,
      env: isolation.env
    })
    child = app.process()
    child.stdout?.on('data', (chunk) => log('stdout', chunk.toString()))
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString()
      log('stderr', text)
      if (text.includes('[window] Main window load failed') && !text.includes('ERR_ABORTED')) {
        fail('window-load', text)
      }
    })
    child.once('exit', (code, signal) => fail('premature-exit', `code=${code} signal=${signal}`))

    stage = 'startup probe'
    probeDeadline = setTimeout(() => fail('timeout', `Timed out during ${stage}`), PROBE_TIMEOUT_MS)
    const context = app.context()
    context.on('weberror', (event) => fail('pageerror', errorDetail(event.error())))
    const seenConsole = new WeakSet()
    const recordConsole = (message) => {
      const type = message.type()
      if ((type !== 'error' && type !== 'warning') || seenConsole.has(message)) {
        return
      }
      seenConsole.add(message)
      const text = message.text()
      log(`console:${type}`, { text, location: message.location() })
      if (type === 'error' && text.includes('render crash contained by boundary')) {
        fail('render-boundary', text)
      }
    }
    context.on('console', recordConsole)
    context.on('requestfailed', (request) => {
      const url = request.url()
      const type = request.resourceType()
      const error = request.failure()?.errorText
      log('requestfailed', { url, type, error })
      if (
        url.startsWith('file:') &&
        ['document', 'script', 'stylesheet'].includes(type) &&
        error !== 'net::ERR_ABORTED'
      ) {
        fail('packaged-resource', `${error} loading ${url}`)
      }
    })

    const page = await observe(app.firstWindow({ timeout: PROBE_TIMEOUT_MS }))
    page.once('crash', () => fail('renderer-crash', page.url()))
    page.once('close', () => fail('premature-window-close', page.url()))
    const checkEntry = (url) => {
      if (!url.startsWith('file:') || fileURLToPath(url) !== entry) {
        fail('renderer-url', `Expected ${entry}; observed ${url}`)
      }
    }
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        const url = frame.url()
        log('navigation', url)
        if (url !== 'about:blank') {
          checkEntry(url)
        }
      }
    })
    if (page.url() !== 'about:blank') {
      checkEntry(page.url())
    }

    // Replay errors from before Playwright returned the window, without putting a
    // diagnostic round trip on the timing path to an actionable board button.
    const bufferedDiagnostics = Promise.all([page.pageErrors(), page.consoleMessages()]).then(
      ([errors, messages]) => {
        for (const error of errors) {
          fail('buffered-pageerror', errorDetail(error))
        }
        messages.forEach(recordConsole)
      }
    )
    const trigger = page.locator(BOARD_TRIGGER)
    const [readyAtMs] = await observe(
      Promise.all([
        trigger.click({ trial: true, timeout: PROBE_TIMEOUT_MS }).then(elapsed),
        bufferedDiagnostics
      ])
    )
    sample.startupMs = readyAtMs

    stage = 'packaged renderer identity'
    checkEntry(page.url())
    const renderer = await observe(
      page.evaluate(async () => {
        const { status } = await window.api.localModules.command({ action: 'status' })
        return {
          url: location.href,
          localModulesExposed: '__quirkyLocalModules' in globalThis,
          statsAvailable: typeof globalThis.__quirkyLocalModules?.stats === 'function',
          enabled: status.enabled,
          available: status.available,
          bindingCount: status.bindings.length
        }
      })
    )
    const runtime = await observe(
      app.evaluate(
        ({ app, BrowserWindow }, url) => ({
          packaged: app.isPackaged,
          appPath: app.getAppPath(),
          executable: process.execPath,
          architecture: process.arch,
          flags: {
            localModules: process.argv.includes('--local-modules'),
            recovery: process.argv.includes('--no-local-modules'),
            background: process.env.QUIRKY_BACKGROUND_LAUNCH === '1',
            headless: process.env.QUIRKY_E2E_HEADLESS === '1'
          },
          home: app.getPath('home'),
          userData: app.getPath('userData'),
          version: app.getVersion(),
          electron: process.versions.electron,
          rendererPid: BrowserWindow.getAllWindows()
            .find((window) => window.webContents.getURL() === url)
            ?.webContents.getOSProcessId(),
          visible: BrowserWindow.getAllWindows().some((window) => window.isVisible())
        }),
        renderer.url
      )
    )
    sample.renderer = renderer
    sample.runtime = runtime
    assert.equal(runtime.packaged, true, 'Electron must run the macOS package')
    assert.equal(runtime.appPath, mode.appAsar, 'Electron must run the supplied package')
    assert.equal(realpathSync(runtime.executable), mode.executablePath, 'Unexpected executable')
    assert.equal(runtime.architecture, 'arm64', 'Expected the native arm64 package')
    assert.deepEqual(runtime.flags, {
      localModules: mode.enabled,
      recovery: false,
      background: true,
      headless: true
    })
    assert.equal(runtime.userData, userDataDir, 'Expected disposable user data')
    fixtures.assertElectronResolvedIsolatedHome(runtime.home, isolation)
    assert.equal(runtime.visible, false, 'The CI launch must stay hidden')
    assert(runtime.rendererPid > 0, 'Expected the packaged window to have a renderer PID')
    assert.equal(renderer.available, mode.available, 'Unexpected companion availability')
    assert.equal(renderer.enabled, mode.enabled, 'Unexpected local modules mode')
    assert.equal(renderer.bindingCount, 0, 'A fresh profile must start without approvals')
    assert.equal(renderer.localModulesExposed, mode.enabled, 'Unexpected local modules global')
    assert.equal(renderer.statsAvailable, mode.enabled, 'Unexpected local modules stats')

    stage = 'idle memory'
    await observe(delay(Math.max(0, readyAtMs + IDLE_MS - elapsed())))
    const metrics = await observe(
      app.evaluate(({ app }) =>
        app.getAppMetrics().map(({ pid, type, memory }) => ({
          pid,
          type,
          workingSetBytes: memory.workingSetSize * 1024
        }))
      )
    )
    const rendererWorkingSetBytes = metrics.find(
      ({ pid }) => pid === runtime.rendererPid
    )?.workingSetBytes
    const totalWorkingSetBytes = metrics.reduce((sum, metric) => sum + metric.workingSetBytes, 0)
    sample.memory = {
      atMs: elapsed(),
      rendererWorkingSetBytes,
      totalWorkingSetBytes,
      processes: metrics
    }
    assert(
      rendererWorkingSetBytes > 0 && totalWorkingSetBytes > 0,
      'Missing idle Electron memory metrics'
    )

    // Keep opening the board out of the startup idle sample, but require a real
    // click and visible board, not just a selector in a partially rendered page.
    stage = 'opening Workspace board'
    await observe(trigger.click({ timeout: PROBE_TIMEOUT_MS }))
    await observe(
      page.getByRole('heading', { name: 'Workspace board', exact: true }).waitFor({
        state: 'visible',
        timeout: PROBE_TIMEOUT_MS
      })
    )
    sample.boardOpenedAtMs = elapsed()
  } catch (error) {
    sample.failure = { stage, error: errorDetail(error) }
    failure = error
  } finally {
    closing = true
    clearTimeout(probeDeadline)
    try {
      if (app) {
        await fixtures.closeElectronAppForE2E(app, {
          process: child,
          cleanupDaemonsForUserDataDir: userDataDir
        })
        sample.exit = { code: child.exitCode, signal: child.signalCode }
        if (!failure) {
          assert.equal(child.exitCode, 0, 'The packaged app did not exit cleanly')
        }
      } else {
        await fixtures.cleanupE2EDaemons(userDataDir)
      }
    } catch (error) {
      sample.shutdownError = errorDetail(error)
      failure ??= error
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch (error) {
      sample.profileCleanupError = errorDetail(error)
      failure ??= error
    }
  }
  if (failure) {
    throw new Error(`${sample.mode} launch ${sample.round} failed`, { cause: failure })
  }
}

function median(values) {
  values.sort((a, b) => a - b)
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2
}

function summarize(modes, samples) {
  const medians = Object.fromEntries(
    modes.map(({ name }) => {
      const launches = samples.filter((sample) => sample.mode === name)
      return [
        name,
        {
          startupMs: median(launches.map((sample) => sample.startupMs)),
          rendererWorkingSetBytes: median(
            launches.map((sample) => sample.memory.rendererWorkingSetBytes)
          ),
          totalWorkingSetBytes: median(launches.map((sample) => sample.memory.totalWorkingSetBytes))
        }
      ]
    })
  )
  const ratiosToStock = Object.fromEntries(
    modes
      .slice(1)
      .map(({ name }) => [
        name,
        Object.fromEntries(
          Object.entries(medians[name]).map(([metric, value]) => [
            metric,
            value / medians.stock[metric]
          ])
        )
      ])
  )
  return { medians, ratiosToStock }
}

assert(
  process.platform === 'darwin' && ['true', '1'].includes(process.env.CI),
  'Run this only in macOS CI'
)
assert(process.env.QUIRKY_LAB_REPORT_DIR, 'QUIRKY_LAB_REPORT_DIR is required')
const reportDir = process.env.QUIRKY_LAB_REPORT_DIR
mkdirSync(reportDir, { recursive: true })
const output = join(reportDir, 'startup-metrics.json')
const report = {
  status: 'running',
  sourceSha: process.env.GITHUB_SHA ?? null,
  arch: process.arch,
  launchesPerMode: LAUNCHES_PER_MODE,
  idleAfterReadyMs: IDLE_MS,
  startupMetric:
    'Wall time from immediately before Playwright launches the executable to an actionable Workspace board trigger in the hidden window.',
  memoryMetric:
    'Electron app.getAppMetrics working set in bytes before opening the board; renderer is the tested window, total sums tracked Electron processes and can double-count shared mappings.',
  samples: []
}

try {
  const stock = executable('QUIRKY_LAB_STOCK_EXECUTABLE')
  const candidate = executable('QUIRKY_E2E_PACKAGED_EXECUTABLE')
  assert.notEqual(stock.appAsar, candidate.appAsar, 'Stock and candidate must be separate packages')
  const modes = [
    { name: 'stock', ...stock, enabled: false, available: false },
    { name: 'candidate-disabled', ...candidate, enabled: false, available: true },
    { name: 'candidate-enabled', ...candidate, enabled: true, available: true }
  ]
  report.modes = modes
  const fixtures = await loadFixtures()
  const profile = fixtures.getE2ECompletedOnboardingProfile()
  profile.settings.uiLanguage = 'en'
  const seed = JSON.stringify(profile)
  for (let round = 0; round < LAUNCHES_PER_MODE; round++) {
    // Rotate the first mode each round so a drift in runner temperature/cache
    // state does not always favor the same launch condition.
    for (let offset = 0; offset < modes.length; offset++) {
      const mode = modes[(round + offset) % modes.length]
      const sample = { mode: mode.name, round: round + 1, diagnostics: [] }
      report.samples.push(sample)
      await measureLaunch(fixtures, mode, seed, sample)
      console.log(
        `[local-modules] ${mode.name} ${sample.round}/${LAUNCHES_PER_MODE}: ${sample.startupMs.toFixed(1)} ms to ready`
      )
    }
  }
  report.summary = summarize(modes, report.samples)
  report.status = 'ok'
  console.log('[local-modules] Startup and idle-memory medians:', JSON.stringify(report.summary))
} catch (error) {
  report.status = 'error'
  report.error = errorDetail(error)
  console.error(error)
  process.exitCode = 1
} finally {
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
  console.log(`[local-modules] Wrote ${output}`)
}
