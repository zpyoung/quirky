import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { captureIssuePanel, prepareIssueArchive } from './helpers/issues-pilot'
import { test, expect } from './helpers/quirky-app'

const tracker = 'quirky.issues'
const pipelines = 'quirky.pipelines'
const present =
  existsSync(resolve('plugins/pipelines/quirky-plugin.json')) &&
  existsSync(resolve('plugins/issues/quirky-plugin.json'))
test.skip(!present, 'Requires both first-party plugin packages')

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [tracker]: ['folder:archive'],
      [pipelines]: ['folder:archive']
    })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      await prepareIssueArchive(directory, 'history')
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
        devPluginPaths: [
          (await buildIssuePilot(base)).root,
          (await buildIssuePilot(base, 'pipelines')).root
        ]
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

test('selects a real Pipeline and keeps local tracking available when Workstreams is missing', async ({
  quirkyPage: page
}) => {
  test.setTimeout(150000)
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
      await window.api.plugins.invokeCommand({
        pluginKey: 'quirky.pipelines',
        commandId: 'panel.action',
        args: {
          projectKey: 'folder:archive',
          action: 'definition.create',
          payload: { id: 'triage-review', name: 'Archive review', starter: 'blank' }
        }
      })
      window.__store?.getState().openModal('worktree-palette')
    },
    [tracker, pipelines]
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
    await button.dispatchEvent('click')
  }
  const open = /ARC-41.*Review the archive/
  await click(open)
  await click('Start work…')
  await expect(frame.getByText(/Workstreams unavailable/)).toBeVisible()

  const picker = frame.getByLabel('Start with')
  await expect(picker.locator('option')).toHaveCount(3)
  await picker.selectOption('triage-review')
  await click('Review start')
  await expect(frame.getByText(/"id": "triage-review"/)).toBeVisible()
  await expect(frame.getByText(/"id": "ARC-41"/)).toBeVisible()
  await expect(frame.getByText(/"brief": "Review the archive"/)).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  try {
    await frame.getByRole('button', { name: 'Approve start' }).scrollIntoViewIfNeeded()
    await captureIssuePanel(page, cdp, 'issues-pipeline-review')
    await click('Approve start')
    await expect(frame.getByText('not_enabled', { exact: true })).toBeVisible()
    await click('Reviews')
    await expect(frame.getByText('Nothing needs review.')).toBeVisible()
    await click(/^Issues/)
    await click(open)
    await frame.getByLabel('Comment', { exact: true }).fill('Can still triage with Workstreams off')
    await click('Add comment')
    await expect(
      frame.getByText('Can still triage with Workstreams off', { exact: true })
    ).toBeVisible()
    await page.evaluate(
      (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
      pipelines
    )
    await click('Start work…')
    await expect(frame.getByText(/Pipelines unavailable/)).toBeVisible()
    await expect(frame.getByText(/Workstreams unavailable/)).toBeVisible()
    await expect(picker).toHaveCount(0)
    await captureIssuePanel(page, cdp, 'issues-both-providers-off')
    await page.evaluate(
      (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
      tracker
    )
    await expect(page.locator('iframe[title="Issues"]')).toHaveCount(0)
  } catch (error) {
    console.log(
      await frame
        .locator('main')
        .innerText({ timeout: 2000 })
        .catch(() => 'Panel closed')
    )
    throw error
  } finally {
    await cdp.detach()
  }
})
