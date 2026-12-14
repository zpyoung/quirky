import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import { prepareIssueArchive, exerciseIssuePanel } from './helpers/issues-pilot'
import { test, expect } from './helpers/quirky-app'
import { linkPilot, pilotVersion } from './helpers/run-history-pilot'

const project = resolve('plugins/issues')
const key = 'quirky.issues'
const present = existsSync(join(project, 'quirky-plugin.json'))
test.skip(!present, 'Optional tracker package is absent')
test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [key]: ['folder:archive'] })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (present) {
        await prepareIssueArchive(directory)
      }
    }
  }
})

test('links the issue tracker, edits a detached project and retains an unsent comment on reload', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(150000)
  const base = await mkdtemp(join(tmpdir(), 'issue-panel-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const frame = page.frameLocator('iframe[title="Issues"]')
  try {
    const root = await createPlugin(base, 'issues', 'quirky')
    await cp(project, root, {
      recursive: true,
      filter: (path) => !/(^|\/)(node_modules|sdk|\.quirky)$/.test(path)
    })
    const modules = join(root, 'node_modules')
    await mkdir(join(modules, '@quirky'), { recursive: true })
    await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
    await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
    for (const name of ['zod', 'yaml']) {
      await cp(resolve('node_modules', name), join(modules, name), {
        recursive: true,
        dereference: true
      })
    }
    const first = await buildPlugin(root, pilotVersion)
    await linkPilot(page, root)
    await page.evaluate(() => {
      const state = window.__store?.getState()
      state?.openSettingsTarget({ pane: 'plugins', repoId: null })
      state?.openSettingsPage()
    })
    await page.getByRole('tab', { name: /^Installed/ }).click()
    const row = page.locator('[data-plugin-key="quirky.issues"]')
    await row.getByRole('button', { name: 'Review & enable' }).click()
    await page
      .getByRole('dialog', { name: 'Review permissions' })
      .getByRole('button', { name: 'Enable plugin' })
      .click()
    await expect(row).toContainText('Enabled')
    await page.evaluate(() => {
      const state = window.__store?.getState()
      state?.closeSettingsPage()
      state?.openModal('worktree-palette')
    })
    const palette = page
      .getByRole('dialog')
      .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
    await palette.getByRole('combobox').fill('Open Issues')
    await palette
      .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
      .click()
    await exerciseIssuePanel(page, root, first, () => buildPlugin(root, pilotVersion))
  } catch (error) {
    console.log(
      await frame
        .locator('main')
        .innerText({ timeout: 2000 })
        .catch(() => 'Panel unavailable')
    )
    throw error
  }
})
