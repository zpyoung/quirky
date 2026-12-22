/**
 * A backdrop click in the Settings → Integrations Linear and Jira connect dialogs must
 * not close the dialog and discard typed credentials. Escape / Cancel stay the explicit discard
 * paths.
 *
 * Mirrors the SSH host form modal guard (tests/e2e/ssh-host-form-modal.spec.ts).
 */

import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { dismissTransientAnnouncement } from './helpers/ssh-config-host-picker'
import { waitForSessionReady } from './helpers/store'
import type { PublicKnownRuntimeEnvironment } from '../../src/shared/runtime-environments'
import { createCompatibleRuntimeStatusResponse } from '../../src/renderer/src/runtime/runtime-compatibility-test-fixture'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'

async function openIntegrationsSettings(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const store = window.__store
    if (!store) {
      throw new Error('window.__store is not available')
    }
    // Why: the spec asserts on English strings; the host may run a non-English locale.
    await store.getState().updateSettings({ uiLanguage: 'en' })
    store.getState().openSettingsTarget({ pane: 'integrations', repoId: null })
    store.getState().openSettingsPage()
  })
  await expect(page.getByPlaceholder('Search settings')).toBeVisible({ timeout: 10_000 })
  await dismissTransientAnnouncement(page)
}

async function clickBackdrop(page: Page): Promise<void> {
  // Why: the overlay is fixed inset-0 and the dialog sits over its center, so click near a corner.
  await page.locator('[data-slot="dialog-overlay"]').click({ position: { x: 8, y: 8 } })
}

test.describe('Settings integrations connect dialogs', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await openIntegrationsSettings(quirkyPage)
  })

  test('Linear API key draft survives a backdrop click but clears on cancel', async ({
    quirkyPage
  }) => {
    const card = quirkyPage.locator('[data-settings-section="integrations-linear"]')
    // Why: the button label depends on connection state; a fresh profile is disconnected.
    const openButton = card.getByRole('button', {
      name: /^(Add Linear access|Add workspace access)$/
    })
    await expect(openButton).toBeVisible({ timeout: 15_000 })
    await openButton.click()

    const dialog = quirkyPage.getByRole('dialog', { name: 'Add Linear access' })
    await expect(dialog).toBeVisible()
    const keyInput = dialog.locator('input[type="password"]')
    await keyInput.fill('lin_api_e2e_secret')

    await clickBackdrop(quirkyPage)
    // Why: assert the settled open state, not the exit-animation frame a broken guard would leave.
    await expect(dialog).toHaveAttribute('data-state', 'open')
    await expect(keyInput).toHaveValue('lin_api_e2e_secret')

    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()

    // Explicit cancel discards; reopening starts empty.
    await openButton.click()
    await expect(dialog.locator('input[type="password"]')).toHaveValue('')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
  })

  test('Jira site URL draft survives a backdrop click', async ({ quirkyPage }) => {
    const card = quirkyPage.locator('[data-settings-section="integrations-jira"]')
    // Why: the button label depends on connection state; a fresh profile is disconnected.
    const openButton = card.getByRole('button', { name: /^(Connect Jira|Add Jira site)$/ })
    await expect(openButton).toBeVisible({ timeout: 15_000 })
    await openButton.click()

    const dialog = quirkyPage.getByRole('dialog', { name: 'Connect Jira site' })
    await expect(dialog).toBeVisible()
    const siteUrlInput = dialog.locator('input[placeholder="https://example.atlassian.net"]')
    await siteUrlInput.fill('https://acme.atlassian.net')

    await clickBackdrop(quirkyPage)
    // Why: assert the settled open state, not the exit-animation frame a broken guard would leave.
    await expect(dialog).toHaveAttribute('data-state', 'open')
    await expect(siteUrlInput).toHaveValue('https://acme.atlassian.net')

    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
  })
})

test('the Settings Host menu reads provider accounts on the chosen host and hides actions when it fails', async ({
  electronApp,
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  const hosts: PublicKnownRuntimeEnvironment[] = [
    { id: 'chosen', name: 'Provider fixture server' },
    { id: 'unavailable', name: 'Unavailable fixture server' }
  ].map(({ id, name }) => ({
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: id,
    preferredEndpointId: 'fixture',
    endpoints: [
      { id: 'fixture', kind: 'websocket', label: 'Fixture', endpoint: 'ws://fixture.example.test' }
    ]
  }))
  const statuses = {
    chosen: createCompatibleRuntimeStatusResponse('chosen'),
    unavailable: createCompatibleRuntimeStatusResponse('unavailable')
  }
  await installRuntimeCallStubs(electronApp)
  await electronApp.evaluate(
    ({ ipcMain }, { hosts, statuses }) => {
      const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
      const disconnected = { connected: false, viewer: null }
      stubs['jira.status'] = () => disconnected
      stubs['linear.status'] = () => disconnected
      ipcMain.removeHandler('runtimeEnvironments:list')
      ipcMain.handle('runtimeEnvironments:list', () => hosts)
      ipcMain.removeHandler('runtimeEnvironments:getStatus')
      ipcMain.handle('runtimeEnvironments:getStatus', (_event, { selector }) =>
        selector === 'chosen' ? statuses.chosen : statuses.unavailable
      )
      ipcMain.removeHandler('runtimeEnvironments:call')
      ipcMain.handle('runtimeEnvironments:call', (_event, { selector, method }) => {
        if (method === 'status.get') {
          return selector === 'chosen' ? statuses.chosen : statuses.unavailable
        }
        const meta = { runtimeId: selector }
        if (selector === 'chosen' && method === 'linear.status') {
          return {
            id: 'linear-status',
            ok: true,
            _meta: meta,
            result: {
              connected: true,
              viewer: null,
              workspaces: [
                {
                  id: 'workspace',
                  displayName: 'Fixture viewer',
                  organizationName: 'Remote Linear workspace'
                }
              ]
            }
          }
        }
        if (selector === 'chosen' && method === 'jira.status') {
          return {
            id: 'jira-status',
            ok: true,
            _meta: meta,
            result: {
              connected: true,
              viewer: null,
              sites: [
                {
                  id: 'site',
                  displayName: 'Remote Jira site',
                  siteUrl: 'https://jira.example.test',
                  accountId: 'fixture-account'
                }
              ]
            }
          }
        }
        return {
          id: 'fixture-error',
          ok: false,
          _meta: meta,
          error: { code: 'unavailable', message: 'Fixture host is unavailable' }
        }
      })
    },
    { hosts, statuses }
  )
  await quirkyPage.evaluate((hosts) => {
    const store = window.__store
    if (!store) {
      throw new Error('window.__store is not available')
    }
    store.setState({ runtimeEnvironments: hosts })
  }, hosts)
  await openIntegrationsSettings(quirkyPage)
  const jira = quirkyPage.locator('[data-settings-section="integrations-jira"]')
  const linear = quirkyPage.locator('[data-settings-section="integrations-linear"]')
  const choose = async (name: string) => {
    await quirkyPage.getByRole('combobox', { name: 'Host', exact: true }).click()
    await quirkyPage.getByRole('combobox', { name: 'Search hosts…' }).fill(name)
    await quirkyPage.getByRole('option', { name, exact: true }).click()
  }

  await expect(jira.getByRole('button', { name: 'Connect Jira', exact: true })).toBeVisible()
  await expect(linear.getByRole('button', { name: 'Add Linear access', exact: true })).toBeVisible()
  await choose('Provider fixture server')
  await expect(jira.getByText('Remote Jira site', { exact: true })).toBeVisible()
  await expect(linear.getByText('Remote Linear workspace', { exact: true })).toBeVisible()
  await choose('Unavailable fixture server')
  await expect(
    jira.getByText('Could not check this host. Try again.', { exact: true })
  ).toBeVisible()
  await expect(
    linear.getByText('Could not check this host. Try again.', { exact: true })
  ).toBeVisible()
  await expect(jira.getByRole('button', { name: /^(Connect Jira|Add Jira site)$/ })).toHaveCount(0)
  await expect(
    linear.getByRole('button', { name: /^(Add Linear access|Add workspace access)$/ })
  ).toHaveCount(0)
})
