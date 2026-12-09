import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

async function openImportDialog(quirkyPage: Page) {
  await waitForSessionReady(quirkyPage)
  await quirkyPage.evaluate(() => {
    const state = window.__store?.getState()
    state?.openSettingsTarget({
      pane: 'browser',
      repoId: null,
      sectionId: 'browser-session-cookies'
    })
    state?.openSettingsPage()
  })
  await quirkyPage.getByRole('button', { name: 'Import Browser Data…' }).click()
  return quirkyPage.getByRole('dialog', { name: 'Import Browser Data' })
}

test('does not offer to import browser data when no source profiles are available', async ({
  quirkyPage
}) => {
  const dialog = await openImportDialog(quirkyPage)
  await expect(
    dialog.getByText('No browser profiles with importable data were found on this computer.')
  ).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
  await test.info().attach('browser-data-import-empty', {
    body: await quirkyPage.screenshot(),
    contentType: 'image/png'
  })
})

test('leaves discovered store extensions unchecked and does not offer non-store extensions', async ({
  electronApp,
  quirkyPage
}) => {
  const home = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const roots = [
    join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
    join(home, '.config', 'google-chrome')
  ]
  const sourceSettings = {
    ['a'.repeat(32)]: {
      state: 1,
      location: 1,
      manifest: {
        name: 'Store fixture extension',
        manifest_version: 3,
        update_url: 'https://clients2.google.com/service/update2/crx'
      }
    },
    ['b'.repeat(32)]: {
      state: 1,
      location: 1,
      manifest: {
        name: 'Non-store fixture extension',
        manifest_version: 3,
        update_url: 'https://example.invalid/update.xml'
      }
    }
  }
  for (const root of roots) {
    const profile = join(root, 'Default')
    await mkdir(profile, { recursive: true })
    await writeFile(
      join(root, 'Local State'),
      JSON.stringify({
        profile: { info_cache: { Default: { name: 'Chrome fixture' } } }
      })
    )
    await writeFile(
      join(profile, 'Preferences'),
      JSON.stringify({
        extensions: { settings: sourceSettings }
      })
    )
  }
  const dialog = await openImportDialog(quirkyPage)
  const storeExtension = dialog.getByRole('checkbox', { name: 'Store fixture extension' })
  await expect(storeExtension).toBeVisible()
  await expect(storeExtension).not.toBeChecked()
  await expect(dialog.getByText('Non-store fixture extension')).toHaveCount(0)
  const submit = dialog.getByRole('button', { name: 'Import', exact: true })
  await expect(submit).toBeDisabled()
  await storeExtension.check()
  await expect(submit).toBeEnabled()
  await test.info().attach('browser-extension-import-selection', {
    body: await quirkyPage.screenshot(),
    contentType: 'image/png'
  })
})
