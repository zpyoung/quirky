import { LOCAL_MODULES_CHANNELS } from '../../src/shared/local-modules/control'
import type { RuntimeWorktreePsSummary } from '../../src/shared/runtime-worktree-contracts'
import {
  SHARED_STYLE,
  STYLE_PROPERTY,
  TIMEOUT,
  addNotesFolder,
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
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { expect, test } from './helpers/quirky-app'

const executable = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE

if (process.env.QUIRKY_LAB_REPORT_DIR !== undefined && !executable) {
  throw new Error('Local modules qualification requires QUIRKY_E2E_PACKAGED_EXECUTABLE')
}
test.skip(!executable, 'requires a packaged Quirky executable')

test.describe('packaged local modules on a paired phone', () => {
  test.use({ quirkyAppExtraArgs: ['--local-modules'] })

  test(
    'keeps an independently paired phone on the actual folder while desktop overrides stay forbidden',
    { tag: '@beside-overrides' },
    async ({ electronApp, registerPostElectronShutdownCleanup }) => {
      test.setTimeout(180_000)
      const quirkyPage = await electronApp.firstWindow({ timeout: TIMEOUT })
      await expectPackagedEntry(electronApp, quirkyPage, 'local-index.html')
      await quirkyPage.waitForLoadState('domcontentloaded')
      const driver = await createLocalModulesProductDriver(electronApp, quirkyPage)
      const source = await createLocalModulesFolder([SHARED_STYLE])
      registerPostElectronShutdownCleanup(source.dispose)
      const data = await createLocalModulesFolder([])
      registerPostElectronShutdownCleanup(data.dispose)
      const workspace = await addNotesFolder(quirkyPage, data)

      const phone = pairMobileClient(await createDesktopMobilePairingOffer(quirkyPage))
      const phoneWorkspace = async () => {
        const { worktrees }: { worktrees: RuntimeWorktreePsSummary[] } = await phone.call(
          'worktree.ps',
          { limit: 200 }
        )
        return worktrees.find((row) => row.path === data.root)
      }
      try {
        await test.step('List the actual local folder from the paired phone', async () => {
          expect(await phoneWorkspace()).toMatchObject({ worktreeId: workspace, path: data.root })
        })

        const styleId = await test.step('Activate a shared style only on desktop', async () => {
          await editSharedStyle(source, 'mobile-isolation')
          const restoreApproval = await stubLocalModuleApproval(electronApp)
          try {
            const id = bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
            await expectConvergence(driver, ['index'])
            await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, 'mobile-isolation', {
              timeout: TIMEOUT
            })
            return id
          } finally {
            await restoreApproval()
          }
        })

        await test.step('Keep the phone on stock state and reject its snapshot request', async () => {
          expect(await phoneWorkspace()).toMatchObject({ worktreeId: workspace, path: data.root })
          expect(await phone.request(LOCAL_MODULES_CHANNELS.snapshot)).toMatchObject({
            ok: false,
            error: { code: 'forbidden' }
          })
        })

        await test.step('Detach the desktop override without disturbing the desktop window', async () => {
          const document = await quirkyPage.evaluate(() => performance.timeOrigin)
          await driver.cli(['detach', styleId])
          await expectConvergence(driver, ['index'])
          await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, '')
          expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(document)
          await expectHidden(electronApp)
        })
      } finally {
        phone.dispose()
      }
    }
  )
})
