import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { paintHiddenWindow } from './helpers/hidden-window-paint'
import { prepareIssueArchive, captureIssuePanel } from './helpers/issues-pilot'
import { test, expect } from './helpers/quirky-app'

const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
test.skip(!present, 'Optional tracker package is absent')
const tracker = 'quirky.issues'
test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [tracker]: ['folder:archive'] })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      await prepareIssueArchive(directory, 'history')
      const base = join(directory, 'authors')
      await mkdir(base)
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        devPluginPaths: [(await buildIssuePilot(base)).root]
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

test('moves a board card, requires a cancellation reason and refuses stale changes', async ({
  quirkyPage: page
}) => {
  test.setTimeout(120000)
  await page.evaluate(async (pluginKey) => {
    const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
    if (!plugin?.consentFingerprint) {
      throw new Error('Missing tracker fixture')
    }
    await window.api.plugins.consent({
      pluginKey,
      reviewedFingerprint: plugin.consentFingerprint,
      decision: 'approve'
    })
    window.__store!.getState().openModal('worktree-palette')
  }, tracker)
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill('Open Issues')
  await palette
    .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
    .click()
  const frame = page.frameLocator('iframe[title="Issues"]')
  const click = async (name: string) => {
    const control = frame.getByRole('button', { name, exact: true })
    await expect(control).toBeVisible({ timeout: 15000 })
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await control.dispatchEvent('click')
  }
  await click('Board')
  const column = (value: string) => frame.locator(`[data-status="${value}"]`)
  const move = frame.getByLabel('Move ARC-41', { exact: true })
  await expect(column('todo')).toContainText('Review the archive')
  await expect(move.locator('option[value=triage]')).toHaveCount(0)
  const grip = column('todo').locator('.drag-grip')
  await paintHiddenWindow(page)
  // the drag needs real input, which a hidden window's frame drops until it has composited
  await expect
    .poll(async () => {
      await grip.hover()
      return grip.evaluate((element) => element.matches(':hover'))
    })
    .toBe(true)
  await grip.dragTo(column('in_progress'))
  await expect(column('in_progress')).toContainText('Review the archive')
  await move.selectOption('canceled')
  const reason = frame.getByLabel('Cancellation reason')
  await expect(reason).toBeVisible()
  await click('Save changes')
  await expect(column('in_progress')).toContainText('Review the archive')
  await click('Cancel')
  await expect(reason).toBeHidden()
  const change = await page.evaluate(
    (pluginKey) =>
      window.api.plugins.invokeCommand({
        pluginKey,
        commandId: 'panel.action',
        args: {
          projectKey: 'folder:archive',
          name: 'update',
          input: { id: 'ARC-41', title: 'Inspect project history', priority: 'high' }
        }
      }),
    tracker
  )
  expect(change).toMatchObject({ ok: true })
  await move.selectOption('done')
  await expect(frame.getByRole('alert')).toContainText('changed by someone else')
  await click('Refresh')
  await expect(column('in_progress')).toContainText('Inspect project history')
  await move.selectOption('canceled')
  await reason.selectOption('already_fixed')
  await click('Save changes')
  await expect(column('canceled')).toContainText('Inspect project history')
  await column('triage').scrollIntoViewIfNeeded()
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, 'issues-board')
  } finally {
    await cdp.detach()
  }
  await click('List')
  await expect(
    frame.getByRole('button', { name: /ARC-41.*Inspect project history.*canceled/ })
  ).toBeVisible()
})
