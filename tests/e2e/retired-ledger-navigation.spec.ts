import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { openFileExplorer } from './helpers/file-explorer'

test.use({
  profileSetup: {
    prepare: async (directory) => {
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.ui = {
        ...profile.ui,
        activeView: 'ledger',
        rightSidebarOpen: true,
        rightSidebarTab: 'ledger'
      }
      profile.settings = { ...profile.settings, pluginSystemEnabled: false }
      await writeFile(file, JSON.stringify(profile))
      await writeFile(join(directory, 'active-view.json'), JSON.stringify({ activeView: 'ledger' }))
    }
  }
})

test('drops obsolete Ledger selections and keeps the workspace and files usable with plugins off', async ({
  quirkyPage: page
}) => {
  const hydrated = await page.evaluate(() => {
    const state = window.__store!.getState()
    return {
      activeView: state.activeView,
      tab: state.rightSidebarTab,
      plugins: state.settings?.pluginSystemEnabled
    }
  })
  expect(hydrated).toEqual({ activeView: 'terminal', tab: 'explorer', plugins: false })
  await expect(
    page.locator('[data-rail-tool="issues"],[data-rail-tool="plugin:quirky.issues/tracker"]')
  ).toHaveCount(0)
  await openFileExplorer(page)
  await expect(page.locator('[data-quirky-explorer-shell]')).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  try {
    const dir = test.info().outputPath('appearance-screenshots')
    await mkdir(dir, { recursive: true })
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(dir, 'retired-ledger-workspace.png'), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
})
