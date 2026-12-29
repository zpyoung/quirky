import type { Page } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import type {} from './helpers/runtime-types'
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
      [pluginKey]: [`project:repo:${repoId}`, 'folder:other', 'folder:notes']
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
      const folderPath = join(directory, 'notes')
      await mkdir(folderPath)
      profile.projectGroups = [
        {
          id: 'root',
          name: 'Examples',
          parentPath: directory,
          parentGroupId: null,
          createdFrom: 'folder-scan',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        }
      ]
      profile.folderWorkspaces = [
        {
          id: 'notes',
          name: 'Notes',
          projectGroupId: 'root',
          folderPath,
          comment: '',
          linkedTask: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        }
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

async function activate(page: Page) {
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
}

test('routes project settings to the approved plugin and removes its search result on disable', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(120000)
  registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
  await activate(page)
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

test('keyboard: edit Issues settings, recover from errors and keep labels scoped to the project', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
  await page.setViewportSize({ width: 1440, height: 960 })
  await activate(page)
  await page.evaluate(() => window.__store!.getState().openModal('worktree-palette'))
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill('Open Issues')
  await palette
    .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
    .click()

  const frame = page.frameLocator('iframe[title="Issues"]:visible')
  const main = frame.getByRole('main')
  const scope = frame.getByLabel('Project or folder', { exact: true })
  const prefix = frame.getByLabel('Issue prefix')
  const days = frame.getByLabel('Days before stale')
  const label = frame.getByLabel('Name', { exact: true })
  const color = frame.getByLabel('Color', { exact: true })
  const settings = frame.getByRole('button', { name: 'Settings', exact: true })
  const project = `project:repo:${repoId}`
  const idle = () => expect(main).not.toHaveAttribute('aria-busy', 'true')
  const openSettings = async () => {
    await expect(scope).toBeEnabled({ timeout: 20000 })
    if ((await scope.inputValue()) !== project) {
      await scope.selectOption(project)
    }
    await expect(settings).toBeVisible()
    await idle()
    await settings.press('Enter')
    await expect(settings).toHaveAttribute('aria-current', 'page')
    await expect(prefix).toBeVisible()
    await idle()
  }
  const saveLabel = async (name: string, value: string) => {
    await label.fill(name)
    await color.selectOption(value)
    await frame.getByRole('button', { name: 'Save label' }).press('Enter')
    await expect(frame.getByText(`${name} · ${value}`, { exact: true })).toBeVisible()
    await idle()
  }
  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string) => {
    await captureIssuePanel(page, cdp, name, frame)
    await testInfo.attach(name, {
      path: testInfo.outputPath('appearance-screenshots', `${name}.png`),
      contentType: 'image/png'
    })
    const layout = await frame.locator('html').evaluate((root) => {
      const nav = root.querySelector('nav')
      return {
        width: root.clientWidth,
        horizontalOverflow: root.scrollWidth - root.clientWidth,
        navOverflow: nav ? nav.scrollWidth - nav.clientWidth : 0,
        focused:
          document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName
      }
    })
    console.log('Issues layout', name, JSON.stringify(layout))
    return layout
  }
  try {
    await openSettings()
    await expect(prefix).toHaveValue('JRN')
    await frame.getByRole('button', { name: 'Decisions', exact: true }).press('Enter')
    await expect(frame.getByRole('heading', { name: 'Decisions' })).toBeVisible()
    await capture('issues-decisions')
    await openSettings()
    const currentTheme = () =>
      frame.locator('html').evaluate((node) => (node.classList.contains('dark') ? 'dark' : 'light'))
    await capture(`issues-settings-${await currentTheme()}-regular-empty`)
    await prefix.fill('x')
    await prefix.press('Enter')
    await expect(prefix).toBeFocused()
    expect(await prefix.evaluate((node: HTMLInputElement) => node.validity.patternMismatch)).toBe(
      true
    )
    await prefix.fill('JNL')
    await prefix.press('Tab')
    await expect(days).toBeFocused()
    for (const invalid of ['0', '3651']) {
      await days.fill(invalid)
      await days.press('Enter')
      await expect(days).toBeFocused()
      expect(await days.evaluate((node: HTMLInputElement) => node.validity.valid)).toBe(false)
    }
    await days.fill('45')
    await prefix.fill('BUG')
    await prefix.press('Enter')
    await expect(frame.getByRole('alert')).toContainText(/reserved/i)
    await expect(days).toHaveValue('45')
    await capture(`issues-settings-${await currentTheme()}-regular-error`)
    await prefix.fill('JNL')
    await days.press('Enter')
    await expect(frame.locator('#feedback')).toHaveText(
      'Saved JNL with a stale threshold of 45 days.'
    )
    await capture(`issues-settings-${await currentTheme()}-regular-saved`)
    await saveLabel('Review', 'teal')
    await saveLabel('Urgent', 'red')
    await scope.selectOption('folder:other')
    await expect(frame.getByRole('alert')).toContainText('Project is not live')
    await expect(prefix).toHaveCount(0)
    await capture(`issues-settings-${await currentTheme()}-regular-detached`)
    await scope.selectOption('folder:notes')
    await expect(settings).toBeVisible()
    await idle()
    await settings.press('Enter')
    await expect(prefix).toBeVisible()
    await expect(prefix).not.toHaveValue('JNL')
    await expect(frame.getByText('Review · teal', { exact: true })).toHaveCount(0)
    await capture(`issues-settings-${await currentTheme()}-regular-folder`)
    await openSettings()
    await page.keyboard.press('Escape')
    await idle()
    console.log(
      'After Escape on Issues settings:',
      await frame.locator('nav [aria-current=page]').allTextContents()
    )
    await openSettings()
    for (const theme of ['light', 'dark'] as const) {
      if ((await currentTheme()) !== theme) {
        await page.evaluate(
          (value) => window.__store!.getState().updateSettingsOrThrow({ theme: value }),
          theme
        )
        await expect(frame.locator('html')).toHaveClass(theme)
        await openSettings()
      }
      await expect(prefix).toHaveValue('JNL')
      await expect(days).toHaveValue('45')
      await expect(frame.getByText('Review · teal', { exact: true })).toBeVisible()
      for (const width of ['regular', 'narrow'] as const) {
        await page.setViewportSize({ width: width === 'regular' ? 1440 : 1050, height: 960 })
        await expect(prefix).toBeVisible()
        const layout = await capture(`issues-settings-${theme}-${width}-populated`)
        if (width === 'narrow') {
          expect.soft(layout.width).toBeLessThan(544)
        } else {
          expect.soft(layout.width).toBeGreaterThan(672)
        }
      }
    }
    await saveLabel('release-readiness-review-for-shared-workspaces', 'purple')
    await capture('issues-settings-dark-narrow-long')
  } finally {
    await cdp.detach()
  }
})

test('opens a project draft with the current editor location and protects existing changes', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(120000)
  registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
  await activate(page)
  await expect(page.locator('button[title="Issues · Issues"]')).toBeVisible({ timeout: 15000 })
  const compose = (relativePath: string, line: number) =>
    page.evaluate(
      ({ filePath, relativePath, line, mac }) => {
        const state = window.__store!.getState()
        const worktreeId = state.activeWorktreeId
        if (!worktreeId) {
          throw new Error('Expected the seeded project')
        }
        state.openFile({ filePath, relativePath, worktreeId, language: 'plaintext', mode: 'edit' })
        const current = window.__store!.getState()
        if (!current.activeFileId || current.activeTabType !== 'editor') {
          throw new Error('Editor could not open')
        }
        current.setEditorCursorLine(current.activeFileId, line)
        return !document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'n',
            code: 'KeyN',
            ctrlKey: !mac,
            metaKey: mac,
            altKey: true,
            bubbles: true,
            cancelable: true
          })
        )
      },
      { filePath: join(repo, relativePath), relativePath, line, mac: process.platform === 'darwin' }
    )
  expect(await compose('README.md', 3)).toBe(true)
  const dialog = page.getByRole('dialog', { name: 'New issue' })
  const frame = dialog.frameLocator('iframe[title="Issues"]')
  const title = frame.getByLabel('Title', { exact: true })
  const location = frame.getByLabel('Location', { exact: true })
  await expect(location).toHaveValue('README.md:3', { timeout: 15000 })
  // The active project is already chosen, so the form offers no chooser.
  await expect(frame.getByLabel('File in', { exact: true })).toHaveCount(0)
  await title.fill('Explain this paragraph')
  await location.fill('README.md:2')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(await compose('CLAUDE.md', 1)).toBe(true)
  await expect(title).toHaveValue('Explain this paragraph')
  await expect(location).toHaveValue('README.md:2')
  const capture = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, capture, 'issues-editor-reference', frame)
  } finally {
    await capture.detach()
  }
})
