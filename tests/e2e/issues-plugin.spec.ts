import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { buildPlugin } from '../../src/cli/plugin-build'
import { prepareIssueArchive, exerciseIssuePanel, captureIssuePanel } from './helpers/issues-pilot'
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
