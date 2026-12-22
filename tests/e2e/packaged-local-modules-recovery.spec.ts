import {
  SHARED_STYLE,
  STYLE_PROPERTY,
  TIMEOUT,
  bindingId,
  createLocalModulesFolder,
  editSharedStyle,
  expectConvergence,
  expectHidden,
  expectPackagedEntry,
  rootStyle
} from './helpers/local-modules-project'
import {
  createLocalModulesProductDriver,
  stubLocalModuleApproval
} from './helpers/local-modules-product-driver'
import { expect, test } from './helpers/quirky-app'

const executable = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE

if (process.env.QUIRKY_LAB_REPORT_DIR !== undefined && !executable) {
  throw new Error('Local modules qualification requires QUIRKY_E2E_PACKAGED_EXECUTABLE')
}
test.skip(!executable, 'requires a packaged Quirky executable')

test.describe('packaged local modules emergency recovery', () => {
  test.use({ quirkyAppExtraArgs: ['--local-modules'] })

  test(
    'recovers a crashed local renderer to the stock document and revokes bindings',
    {
      tag: '@renderer-recovery'
    },
    async ({ electronApp, registerPostElectronShutdownCleanup }) => {
      test.setTimeout(120_000)
      const page = await electronApp.firstWindow({ timeout: TIMEOUT })
      const localUrl = await expectPackagedEntry(electronApp, page, 'local-index.html')
      const stockUrl = new URL('index.html', localUrl).href
      await page.waitForLoadState('domcontentloaded')
      const driver = await createLocalModulesProductDriver(electronApp, page)
      const source = await createLocalModulesFolder([SHARED_STYLE])
      registerPostElectronShutdownCleanup(source.dispose)
      const restoreApproval = await stubLocalModuleApproval(electronApp)
      try {
        await test.step('Activate the real shared style on the hidden window', async () => {
          await editSharedStyle(source, 'crash-recovery')
          bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
          await expectConvergence(driver, ['index'])
          await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'crash-recovery', {
            timeout: TIMEOUT
          })
          await expectHidden(electronApp)
        })

        await test.step('Crash the local renderer and load the stock document', async () => {
          // The app's native watchdog owns recovery, so observe its WebContents directly.
          const recovery = await electronApp.evaluateHandle(
            ({ BrowserWindow }, target) => {
              const window = BrowserWindow.getAllWindows().find(
                (candidate) => candidate.webContents.getURL() === target.localUrl
              )
              if (!window) {
                throw new Error('Local renderer missing before simulated crash')
              }
              const contents = window.webContents
              let crashed = false
              let loaded = ''
              const onGone = () => {
                crashed = true
              }
              const onLoad = () => {
                if (crashed) {
                  loaded = contents.getURL()
                }
              }
              contents.once('render-process-gone', onGone)
              contents.on('did-finish-load', onLoad)
              contents.forcefullyCrashRenderer()
              return {
                status: () => ({ crashed, loaded }),
                // Read-only surface probe on this same recovered WebContents; the
                // original Playwright Page is stale after the crash.
                probe: async () =>
                  // SAFETY: executeJavaScript returns any; shape is fixed by the literal probe.
                  (await contents.executeJavaScript(
                    `({
                  url: location.href,
                  style: getComputedStyle(document.documentElement)
                    .getPropertyValue(${JSON.stringify(target.styleProperty)})
                    .trim(),
                  runtime: Reflect.has(globalThis, '__quirkyLocalModules'),
                  snapshot: typeof window.api.localModules?.snapshot
                })`
                  )) as { url: string; style: string; runtime: boolean; snapshot: string },
                dispose: () => {
                  contents.off('render-process-gone', onGone)
                  contents.off('did-finish-load', onLoad)
                }
              }
            },
            { localUrl, styleProperty: STYLE_PROPERTY }
          )
          try {
            await expect
              .poll(() => recovery.evaluate((probe) => probe.status()), { timeout: TIMEOUT })
              .toEqual({ crashed: true, loaded: stockUrl })
            await expect
              .poll(async () => (await driver.cli(['status'])).status, { timeout: TIMEOUT })
              .toMatchObject({ enabled: false, bindings: [] })
            await expect
              .poll(() => recovery.evaluate((probe) => probe.probe()), { timeout: TIMEOUT })
              .toEqual({ url: stockUrl, style: '', runtime: false, snapshot: 'undefined' })
            await expectHidden(electronApp)
          } finally {
            await recovery.evaluate((probe) => probe.dispose())
            await recovery.dispose()
          }
        })
      } finally {
        await restoreApproval()
      }
    }
  )
})
