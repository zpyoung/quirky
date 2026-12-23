import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { captureIssuePanel } from './helpers/issues-pilot'
import { prepareLegacyTracker } from './helpers/legacy-tracker-profile'
import { expect, test } from './helpers/quirky-app'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import type { Page } from '@stablyai/playwright-test'

const pluginKey = 'quirky.issues'
const repoId = 'demo-project'
const projectKey = `project:repo:${repoId}`
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
let repo = ''

// Stands in for OpenCode: it opens a composer the way the real one does, then records its
// arguments and input, since a launch may hand over the prompt either way.
const agentDirectory = mkdtempSync(join(tmpdir(), 'quirky-cutover-agent-'))
const received = join(agentDirectory, 'received.txt')
writeFileSync(
  join(agentDirectory, 'opencode'),
  `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
if (process.argv.includes('--version')) {
  console.log('1.0.0')
  process.exit(0)
}
appendFileSync(${JSON.stringify(received)}, process.argv.slice(2).join(' '))
process.stdin.setRawMode?.(true)
process.stdin.resume()
const working = () => process.stdout.write('\\x1b]0;OpenCode working\\x07')
process.stdin.on('data', (data) => {
  appendFileSync(${JSON.stringify(received)}, data)
  working()
})
process.stdout.write('\\x1b[?2004h\\x1b[2J\\x1b[HReady\\r\\n> \\x1b[?25h')
if (process.argv.includes('--prompt')) {
  working()
}
`,
  { mode: 0o755 }
)

test.skip(!present, 'Optional tracker package is absent')
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: { PATH: [agentDirectory, process.env.PATH ?? ''].join(delimiter) }
})
test.afterAll(() => rm(agentDirectory, { recursive: true, force: true }))

function legacyProfile(version: 1 | 2) {
  return {
    prepare: async (directory: string) => {
      if (!present) {
        return
      }
      await prepareLegacyTracker(directory, projectKey, version)
      repo = createSeededTestRepo({ publishPath: false })
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.repos = [
        { id: repoId, path: repo, displayName: 'Journal', badgeColor: 'blue', addedAt: Date.now() }
      ]
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        defaultTuiAgent: 'opencode',
        agentCmdOverrides: { opencode: join(agentDirectory, 'opencode') }
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
}

async function grantAndOpenImportedIssue(page: Page) {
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

  return { frame, click }
}

test.describe('an old tracker at schema version 2, as real profiles have it', () => {
  test.use({ profileSetup: legacyProfile(2) })

  test('grants a project in Settings, imports the old tracker and starts an agent on an old issue', async ({
    quirkyPage: page,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
    const { frame, click } = await grantAndOpenImportedIssue(page)

    await click('Start work…')
    const dialog = frame.getByRole('dialog', { name: 'Start work on ARC-41' })
    await expect(dialog.getByLabel('Agent', { exact: true })).toHaveValue('opencode', {
      timeout: 30000
    })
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
      // The list keeps its own copy of the marker, hidden behind the open issue.
      await expect(
        frame.getByRole('region', { name: 'Issue details' }).getByText('opencode working')
      ).toBeVisible({ timeout: 15000 })
      await expect(frame.getByText(/did not receive the prompt/)).toHaveCount(0)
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
    const prompt = () => readFile(received, 'utf8').catch(() => '')
    await expect.poll(prompt, { timeout: 30000 }).toContain('Work on ARC-41: Review the archive')
    expect((await prompt()).split('Work on ARC-41').length - 1).toBe(1)
  })
})

test.describe('an old tracker still at schema version 1', () => {
  test.use({ profileSetup: legacyProfile(1) })

  test('is upgraded privately and imported', async ({
    quirkyPage: page,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
    await grantAndOpenImportedIssue(page)
  })
})
