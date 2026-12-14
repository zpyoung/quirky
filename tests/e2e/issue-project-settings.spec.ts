import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { prepareEmptyTracker } from './helpers/issue-plugin-build'
import { captureIssuePanel } from './helpers/issues-pilot'
import { test, expect } from './helpers/quirky-app'
import { createSeededTestRepo } from './helpers/seeded-test-repo'

const pluginKey = 'quirky.issues'
const repoId = 'demo-project'
let repo: string
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
test.skip(!present, 'Optional tracker package is absent')
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [pluginKey]: [`project:repo:${repoId}`, 'folder:other']
    })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      const base = join(directory, 'authors')
      await mkdir(base)
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      repo = createSeededTestRepo({ publishPath: false })
      profile.repos = [
        { id: repoId, path: repo, displayName: 'Journal', badgeColor: 'blue', addedAt: Date.now() }
      ]
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        devPluginPaths: [await prepareEmptyTracker(base, directory)]
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

test('routes project settings to the approved plugin and removes its search result on disable', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(120000)
  registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
  await page
    .locator('[role="option"][data-worktree-id^="demo-project::"]')
    .first()
    .click({ timeout: 30000 })
  await page.evaluate(async (key) => {
    const plugin = (await window.api.plugins.list()).find((row) => row.pluginKey === key)
    if (!plugin?.consentFingerprint) {
      throw new Error('Missing tracker')
    }
    await window.api.plugins.consent({
      pluginKey: key,
      reviewedFingerprint: plugin.consentFingerprint,
      decision: 'approve'
    })
  }, pluginKey)
  const open = async () => {
    await page.evaluate((id) => {
      const store = window.__store!.getState()
      store.openSettingsTarget({ pane: 'repo', repoId: id })
      store.openSettingsPage()
    }, repoId)
    const search = page.getByPlaceholder('Search settings')
    await expect(search).toBeVisible()
    await search.fill('stale')
  }
  const entry = page.getByRole('button', { name: 'Issue prefix and triage', exact: true })
  const frame = page.frameLocator('iframe[title="Issues"]')
  const scope = frame.getByLabel('Project or folder', { exact: true })
  const prefix = frame.getByLabel('Issue prefix')
  const days = frame.getByLabel('Days before stale')
  await open()
  await entry.click({ timeout: 15000 })
  await expect(scope).toHaveValue(`project:repo:${repoId}`, { timeout: 15000 })
  await expect(prefix).toHaveValue('JRN')
  await expect(frame.getByRole('main')).not.toHaveAttribute('aria-busy', 'true')
  await prefix.fill('JNL')
  await days.fill('45')
  await expect(prefix).toHaveValue('JNL')
  await expect(days).toHaveValue('45')
  const save = frame.getByRole('button', { name: 'Save settings' })
  await expect(save).toBeEnabled()
  // Hidden Electron frames can lose pointer input while the settings pane closes.
  await save.dispatchEvent('click')
  await expect(frame.locator('#feedback')).toHaveText(
    'Saved JNL with a stale threshold of 45 days.'
  )
  await expect(prefix).toHaveValue('JNL')
  await expect(days).toHaveValue('45')
  await expect(frame.getByRole('main')).not.toHaveAttribute('aria-busy', 'true')
  await scope.selectOption('folder:other')
  await expect(scope).toHaveValue('folder:other')
  await expect(prefix).toHaveCount(0)
  await open()
  await entry.click()
  await expect(scope).toHaveValue(`project:repo:${repoId}`)
  await expect(prefix).toHaveValue('JNL')
  await expect(days).toHaveValue('45')
  const capture = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, capture, 'issues-project-settings')
  } finally {
    await capture.detach()
  }
  await open()
  await expect(entry).toBeVisible()
  await page.evaluate(
    (key) => window.api.plugins.setEnabled({ pluginKey: key, enabled: false }),
    pluginKey
  )
  await expect(entry).toHaveCount(0)
})
