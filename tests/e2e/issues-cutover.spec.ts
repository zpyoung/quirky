import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { configureGoldenStubAgent, getGoldenStubAgentLaunchEnv } from './helpers/golden-stub-agent'
import { captureIssuePanel } from './helpers/issues-pilot'
import { prepareLegacyTracker } from './helpers/legacy-tracker-profile'
import { expect, test } from './helpers/quirky-app'
import { createSeededTestRepo } from './helpers/seeded-test-repo'

const pluginKey = 'quirky.issues'
const repoId = 'demo-project'
const projectKey = `project:repo:${repoId}`
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
let repo = ''

test.skip(!present, 'Optional tracker package is absent')
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: Object.fromEntries(
    Object.entries(getGoldenStubAgentLaunchEnv()).map(([key, value]) => [key, value ?? ''])
  ),
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      await prepareLegacyTracker(directory, projectKey)
      repo = createSeededTestRepo({ publishPath: false })
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.repos = [
        { id: repoId, path: repo, displayName: 'Journal', badgeColor: 'blue', addedAt: Date.now() }
      ]
      profile.settings = { ...profile.settings, pluginSystemEnabled: true }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

test('grants a project in Settings, imports the old tracker and starts an agent on an old issue', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(300000)
  registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
  await configureGoldenStubAgent(page, { agent: 'grok' })
  await page
    .locator(`[role="option"][data-worktree-id^="${repoId}::"]`)
    .first()
    .click({ timeout: 30000 })
  await page.evaluate(() => {
    const store = window.__store!.getState()
    store.openSettingsTarget({ pane: 'plugins', repoId: null })
    store.openSettingsPage()
  })
  await page.getByRole('tab', { name: /^Installed/ }).click()
  const row = page.locator(`[data-plugin-key="${pluginKey}"]`)
  await row.getByRole('button', { name: 'Choose projects' }).click({ timeout: 30000 })
  const chooser = page.getByRole('dialog', { name: 'Choose projects' })
  const project = chooser.locator(`[data-project-key="${projectKey}"]`)
  await expect(project).not.toBeChecked()
  await project.click()
  await chooser.getByRole('button', { name: 'Save' }).click()
  const review = page.getByRole('dialog', { name: 'Review access and content' })
  await expect(review).toContainText(projectKey, { timeout: 15000 })
  await review.getByRole('button', { name: 'Enable plugin' }).click()
  await expect(row).toContainText('Enabled')
  await page.evaluate(() => {
    const store = window.__store!.getState()
    store.closeSettingsPage()
    store.openModal('worktree-palette')
  })
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill('Open Issues')
  await palette
    .locator(`[data-value="quick-action:plugin-panel:plugin:${pluginKey}/tracker"]`)
    .click()

  const frame = page.frameLocator('iframe[title="Issues"]')
  const click = async (name: string | RegExp) => {
    const button = frame.getByRole('button', { name, exact: typeof name === 'string' })
    await expect(button).toBeVisible({ timeout: 15000 })
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await expect(button).toBeEnabled()
    await button.dispatchEvent('click')
  }
  const old = frame.getByRole('button', { name: /ARC-41.*Review the archive/ })
  await expect(old).toBeVisible({ timeout: 30000 })
  await click(/ARC-41.*Review the archive/)
  await expect(frame.getByText('Recorded before import')).toBeVisible()

  await click('Start work…')
  const dialog = frame.getByRole('dialog', { name: 'Start work on ARC-41' })
  await expect(dialog.getByLabel('Agent', { exact: true })).toHaveValue('grok', { timeout: 30000 })
  await expect(dialog.getByLabel('New worktree')).toBeChecked()
  await expect(dialog.getByLabel('Prompt', { exact: true })).toHaveValue(
    /^Work on ARC-41: Review the archive/
  )
  await dialog.getByLabel('Worktree', { exact: true }).fill('arc-41-review')
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, 'issues-start-agent')
    await dialog.getByRole('button', { name: 'Start', exact: true }).dispatchEvent('click')
    // The dialog keeps checking while the worktree is created and the agent boots.
    await expect(dialog).toHaveCount(0, { timeout: 150000 })
    await expect(frame.getByText(/grok working/i).first()).toBeVisible({ timeout: 15000 })
    await captureIssuePanel(page, cdp, 'issues-agent-working')
  } finally {
    await cdp.detach()
  }
  const started = () =>
    page.evaluate((id) => {
      const trees = window.__store!.getState().worktreesByRepo[id] ?? []
      return trees.filter((tree) => tree.branch?.endsWith('arc-41-review')).length
    }, repoId)
  await expect.poll(started, { timeout: 30000 }).toBe(1)
})
