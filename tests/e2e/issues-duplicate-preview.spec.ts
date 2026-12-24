import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { prepareIssueArchive, captureIssuePanel } from './helpers/issues-pilot'
import { test, expect } from './helpers/quirky-app'

const tracker = 'quirky.issues'
const projectKey = 'folder:archive'
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
test.skip(!present, 'Optional tracker package is absent')
test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [tracker]: [projectKey] })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      await prepareIssueArchive(directory)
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

test('shows the completed pinning request before filing in both issue forms and still lets a human file', async ({
  quirkyPage: page
}) => {
  test.setTimeout(150000)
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
  }, tracker)
  const action = (name: string, input: Record<string, unknown>) =>
    page.evaluate(
      ({ pluginKey, projectKey, name, input }) =>
        window.api.plugins.invokeCommand({
          pluginKey,
          commandId: 'panel.action',
          args: { projectKey, name, input }
        }),
      { pluginKey: tracker, projectKey, name, input }
    )
  expect(await action('configure', { prefix: 'WRK2' })).toMatchObject({ ok: true })
  for (const title of [
    'Notes on changes',
    'Bring today up to date',
    'Days waiting for me',
    'Mute a repository',
    'Snooze a change',
    'Pin a digest item so it stays on top'
  ]) {
    expect(await action('create', { title, kind: 'task' })).toMatchObject({ ok: true })
  }
  expect(await action('update', { id: 'WRK2-6', status: 'done' })).toMatchObject({ ok: true })
  await page.evaluate(() => window.__store!.getState().openModal('worktree-palette'))
  const palette = page.getByRole('dialog').filter({
    has: page.getByRole('heading', { name: 'Jump to...' })
  })
  await palette.getByRole('combobox').fill('Open Issues')
  await palette
    .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
    .click()
  const frame = page.frameLocator('iframe[title="Issues"]')
  const click = async (name: string) => {
    const control = frame.getByRole('button', { name, exact: true })
    await expect(control).toBeVisible({ timeout: 20000 })
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await control.dispatchEvent('click')
  }
  const title = 'Pin a change so it stays at the top of the digest'
  const description =
    'I want to pin a change so it stays at the top of the digest until I unpin it, whatever day I am looking at. A pin button on each change, pinned ones in their own short list at the top, and it survives a restart. Needs both the service and the web page. Merge both when they are green and one other agent has looked.'
  await click('New issue')
  await frame.getByLabel('Title', { exact: true }).fill(title)
  await frame.getByLabel('Description', { exact: true }).fill(description)
  const match = frame.getByRole('button', {
    name: /WRK2-6.*Pin a digest item so it stays on top.*done/
  })
  await expect(match).toBeVisible()
  await expect(frame.getByRole('heading', { name: 'Possible duplicates' })).toBeVisible()
  await expect(frame.getByLabel('Description', { exact: true })).toHaveValue(description)
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, 'issues-duplicate-preview')
    await match.dispatchEvent('click')
    await expect(
      frame.getByRole('heading', { name: 'WRK2-6 · Pin a digest item so it stays on top' })
    ).toBeVisible()
    await click('Back to issues')
    await page.evaluate((mac) => {
      document.body.dispatchEvent(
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
    }, process.platform === 'darwin')
    const dialog = page.getByRole('dialog', { name: 'New issue' })
    const compose = dialog.frameLocator('iframe[title="Issues"]')
    await compose.getByLabel('Title', { exact: true }).fill(title)
    await compose.getByLabel('Description', { exact: true }).fill(description)
    await expect(
      compose.getByRole('button', { name: /WRK2-6.*Pin a digest item so it stays on top.*done/ })
    ).toBeVisible()
    await captureIssuePanel(page, cdp, 'issues-duplicate-quick-create', compose)
    await compose
      .getByRole('button', { name: 'Create and open', exact: true })
      .dispatchEvent('click')
    await expect(compose.getByRole('heading', { name: `WRK2-7 · ${title}` })).toBeVisible()
  } finally {
    await cdp.detach()
  }
})
