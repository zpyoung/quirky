import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { buildPlugin } from '../../src/cli/plugin-build'
import { prepareIssueArchive, exerciseIssuePanel, captureIssuePanel } from './helpers/issues-pilot'
import { test, expect } from './helpers/quirky-app'
import { expectInactiveTracker } from './helpers/inactive-tracker'
import { openFileExplorer } from './helpers/file-explorer'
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
    const { root, build: first } = await buildIssuePilot(base)
    await linkPilot(page, root)
    await page.evaluate(() => {
      const state = window.__store?.getState()
      state?.openSettingsTarget({ pane: 'plugins', repoId: null })
      state?.openSettingsPage()
    })
    await page.getByRole('tab', { name: /^Installed/ }).click()
    const row = page.locator('[data-plugin-key="quirky.issues"]')
    await row.getByRole('button', { name: 'Review & enable' }).click()
    const review = page.getByRole('dialog', { name: 'Review access and content' })
    await expect(review).toContainText('Show issue list')
    await expect(review).toContainText('New issue')
    await review.getByRole('button', { name: 'Enable plugin' }).click()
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

test('uses the desktop language while keeping issue content and edit routes intact', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(120000)
  const base = await mkdtemp(join(tmpdir(), 'issue-language-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await linkPilot(page, (await buildIssuePilot(base)).root)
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
    await window.__store!.getState().updateSettingsOrThrow({ uiLanguage: 'es' })
    window.__store!.getState().openModal('worktree-palette')
  }, key)
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Saltar a...' }) })
  await palette.getByRole('combobox').fill('Issues')
  await palette
    .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
    .click()
  const frame = page.frameLocator('iframe[title="Issues"]')
  const click = async (name: string) => {
    const control = frame.getByRole('button', { name, exact: true })
    await expect(control).toBeEnabled({ timeout: 15000 })
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await control.dispatchEvent('click')
  }
  await expect(frame.getByLabel('Proyecto o carpeta')).toBeVisible({ timeout: 15000 })
  await click('Nueva incidencia')
  const title = frame.getByLabel('Título', { exact: true })
  await title.fill('Settings')
  await frame.getByLabel('Prioridad', { exact: true }).selectOption({ label: 'alta' })
  await click('Registrar incidencia')
  await expect(frame.getByRole('heading', { name: 'ARC-1 · Settings' })).toBeVisible()
  await click('Editar')
  await expect(title).toHaveValue('Settings')
  await expect(frame.getByLabel('Prioridad', { exact: true })).toHaveValue('high')
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, 'issues-language')
  } finally {
    await cdp.detach()
  }
  await click('Cancelar')
  await click('Decisiones')
  await click('Nueva decisión')
  await expect(frame.getByLabel('Consecuencias')).toBeVisible()
})

for (const disable of ['tracker', 'all plugins']) {
  test(`retains an Issues draft across shortcuts and releases both bindings on disabling ${disable}`, async ({
    quirkyPage: page,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(120000)
    const base = await mkdtemp(join(tmpdir(), 'issue-keys-'))
    registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
    await linkPilot(page, (await buildIssuePilot(base)).root)
    const press = (key: 'y' | 'n') =>
      page.evaluate(
        ({ key, mac }) =>
          !document.body.dispatchEvent(
            new KeyboardEvent('keydown', {
              key,
              code: key === 'y' ? 'KeyY' : 'KeyN',
              ctrlKey: !mac,
              metaKey: mac,
              altKey: key === 'n',
              shiftKey: key === 'y',
              bubbles: true,
              cancelable: true
            })
          ),
        { key, mac: process.platform === 'darwin' }
      )
    expect(await press('y')).toBe(false)
    expect(await press('n')).toBe(false)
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
    }, key)
    const dialog = page.getByRole('dialog', { name: 'New issue' })
    const compose = dialog.frameLocator('iframe[title="Issues"]')
    await expect.poll(() => press('n')).toBe(true)
    const title = compose.getByLabel('Title', { exact: true })
    await expect(title).toBeEditable({ timeout: 20000 })
    await title.fill('Keep this draft when I return to the list')
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(await press('y')).toBe(true)
    const list = page.frameLocator('iframe[title="Issues"]')
    await expect(list.getByText('No issues here.', { exact: false })).toBeVisible()
    expect(await press('n')).toBe(true)
    await expect(title).toHaveValue('Keep this draft when I return to the list')
    const cdp = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, cdp, 'issues-shortcut-draft', compose)
    } finally {
      await cdp.detach()
    }
    await (disable === 'tracker'
      ? page.evaluate(
          (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
          key
        )
      : page.evaluate(() =>
          window.__store!.getState().updateSettingsOrThrow({ pluginSystemEnabled: false })
        ))
    await expectInactiveTracker(page)
    expect(await press('y')).toBe(false)
    expect(await press('n')).toBe(false)
    await openFileExplorer(page)
    await expect(page.locator('[data-quirky-explorer-shell]')).toBeVisible()
  })
}

test.describe('imported automation', () => {
  test.use({
    profileSetup: {
      prepare: async (directory) => {
        if (present) {
          await prepareIssueArchive(directory, 'automation')
        }
      }
    }
  })
  test('pages imported runs and events independently after removing the source', async ({
    quirkyPage: page,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(120000)
    const base = await mkdtemp(join(tmpdir(), 'issue-runs-'))
    registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
    await linkPilot(page, (await buildIssuePilot(base)).root)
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
    }, key)
    const palette = page.getByRole('dialog').filter({
      has: page.getByRole('heading', { name: 'Jump to...' })
    })
    await palette.getByRole('combobox').fill('Open Issues')
    await palette
      .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
      .click()
    const frame = page.frameLocator('iframe[title="Issues"]')
    const press = async (name: string, region?: string) => {
      const scope = region ? frame.getByRole('region', { name: region, exact: true }) : frame
      const control = scope.getByRole('button', { name, exact: true })
      await expect(control).toBeVisible({ timeout: 20000 })
      await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
      await control.dispatchEvent('click')
    }
    const event = (n: number) => frame.getByText(`Archived event ${n}`, { exact: true })
    const run = (n: number) =>
      frame.getByRole('button', { name: `Annotate a new bug · ARC-${n}`, exact: true })
    await press('Runs')
    await expect(run(26)).toBeVisible()
    await expect(run(1)).toHaveCount(0)
    await press('Older', 'Runs')
    await expect(run(1)).toBeVisible()
    await expect(event(26)).toBeVisible()
    await press('Older', 'Recent events')
    await expect(event(1)).toBeVisible()
    await expect(event(26)).toHaveCount(0)
    await press('Annotate a new bug · ARC-1')
    await expect(frame.getByRole('heading', { name: 'Events', exact: true })).toBeVisible()
    await expect(event(1)).toBeVisible()
    await press('Back to history')
    await expect(run(1)).toBeVisible()
    await expect(event(1)).toBeVisible()
    const cdp = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, cdp, 'issues-automation-history')
    } finally {
      await cdp.detach()
    }
    await press('Newer', 'Runs')
    await expect(run(26)).toBeVisible()
    await expect(event(1)).toBeVisible()
    await press('Newer', 'Recent events')
    await expect(event(26)).toBeVisible()
  })
})
