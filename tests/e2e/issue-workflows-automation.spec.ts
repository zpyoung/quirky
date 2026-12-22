import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { prepareIssueArchive, captureIssuePanel } from './helpers/issues-pilot'
import { expect, test } from './helpers/quirky-app'

const tracker = 'quirky.issues'
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
test.skip(!present, 'Optional tracker package is absent')

const APPROVAL_WORKFLOW_YAML = `id: e2e-approval
name: E2E approval
claims_issue: true
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: hold
steps:
  hold:
    wait: { for: approval }
    met: end
`

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [tracker]: ['folder:archive']
    })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      await prepareIssueArchive(directory)
      const base = join(directory, 'authors')
      const folderPath = join(directory, 'archive')
      await mkdir(base)
      await mkdir(folderPath)
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.projectGroups = [
        {
          id: 'root',
          name: 'History',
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
          id: 'archive',
          projectGroupId: 'root',
          name: 'Archive',
          folderPath,
          linkedTask: null,
          comment: '',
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
        devPluginPaths: [(await buildIssuePilot(base)).root]
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

test('edits a starter, rejects broken YAML and answers an approval on the issue', async ({
  quirkyPage: page
}) => {
  test.setTimeout(180000)
  await page.evaluate(
    async (keys) => {
      for (const pluginKey of keys) {
        const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        if (!plugin?.consentFingerprint) {
          throw new Error(`Missing ${pluginKey} fixture`)
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: plugin.consentFingerprint,
          decision: 'approve'
        })
      }
      window.__store?.getState().openModal('worktree-palette')
    },
    [tracker]
  )
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill('Open Issues')
  await palette
    .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
    .click()
  const frame = page.frameLocator('iframe[title="Issues"]')
  const click = async (name: string | RegExp) => {
    const button = frame.getByRole('button', { name, exact: typeof name === 'string' })
    await expect(button).toBeVisible({ timeout: 15000 })
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await expect(button).toBeEnabled()
    await button.dispatchEvent('click')
  }
  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string) => {
    await captureIssuePanel(page, cdp, name)
    const dir = test.info().outputPath('issue-workflows-screenshots')
    await mkdir(dir, { recursive: true })
    const image = await readFile(test.info().outputPath('appearance-screenshots', `${name}.png`))
    await writeFile(join(dir, `${name}.png`), image)
  }
  try {
    await click(/^Workflows/)
    await expect(frame.getByRole('button', { name: 'Start from scratch' })).toBeVisible()
    await expect(frame.getByRole('button', { name: 'Route to a workstream' })).toBeVisible()
    await expect(frame.getByRole('button', { name: 'Follow up after merge' })).toBeVisible()
    await capture('starters')
    await click('Fix a bug')
    await capture('editor-visual')
    await click('YAML')
    const yaml = frame.getByLabel('Rule YAML')
    await expect(yaml).toHaveValue(/name: Fix a bug/)
    await yaml.fill('name: [unterminated')
    await expect(yaml).toHaveAttribute('aria-invalid', 'true')
    await expect(frame.getByRole('alert')).toBeVisible()
    await expect(frame.getByRole('button', { name: 'Save rule' })).toBeDisabled()
    await capture('editor-problems')
    await click('Back to workflows')
    await click('Start from scratch')
    await click('YAML')
    await expect(yaml).toHaveValue('')
    await yaml.fill(APPROVAL_WORKFLOW_YAML)
    await expect(frame.getByText('No validation problems.')).toBeVisible()
    await click('Save rule')
    await expect(frame.getByRole('heading', { name: 'E2E approval' })).toBeVisible()
    await click('Back to workflows')
    await click('Pause automation')
    await expect(frame.getByRole('button', { name: 'Resume and start held runs' })).toBeVisible()
    await capture('paused-notice')
    await click('Resume and dismiss held runs')
    await click('Enable')
    await expect(frame.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
    await click('New issue')
    await frame.getByLabel('Title', { exact: true }).fill('Banner e2e bug')
    await frame.getByLabel('Kind', { exact: true }).selectOption('bug')
    await frame.getByLabel('Status', { exact: true }).selectOption('todo')
    await click('File issue')
    const comment = frame.getByLabel('Comment', { exact: true })
    await comment.fill('Keep this unsent note')
    const approve = frame.getByRole('button', { name: 'Approve', exact: true })
    await expect(approve).toBeVisible({ timeout: 60000 })
    await expect(comment).toHaveValue('Keep this unsent note')
    await capture('approval-banner')
    await click('Dismiss')
    await expect(approve).toHaveCount(0)
    await expect(comment).toHaveValue('Keep this unsent note')
    await click('New issue')
    await frame.getByLabel('Title', { exact: true }).fill('Answer me from the inbox')
    await frame.getByLabel('Kind', { exact: true }).selectOption('bug')
    await frame.getByLabel('Status', { exact: true }).selectOption('todo')
    await click('File issue')
    await expect(approve).toBeVisible({ timeout: 60000 })
    await page.evaluate(() => {
      const store = window.__store!.getState()
      store.setRightSidebarTab('needs-you')
      store.setRightSidebarOpen(true)
    })
    const waiting = page.getByRole('region', { name: 'Waiting on you' })
    await expect(waiting.getByText(/waiting for your approval on ARC-2/)).toBeVisible({
      timeout: 30000
    })
    // The offer dismissed inside the panel must not stay in the inbox.
    await expect(waiting.getByText(/waiting for your approval on ARC-1/)).toHaveCount(0)
    await waiting.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(waiting.getByText(/waiting for your approval on ARC-2/)).toHaveCount(0)
    await expect(approve).toHaveCount(0, { timeout: 30000 })
    await click('Runs')
    await click('E2E approval · ARC-1')
    await expect(frame.getByRole('heading', { name: 'Events', exact: true })).toBeVisible()
    await expect(frame.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
  } catch (error) {
    console.log(
      await frame
        .locator('main')
        .innerText({ timeout: 2000 })
        .catch(() => 'Panel unavailable')
    )
    throw error
  } finally {
    await cdp.detach()
  }
})
