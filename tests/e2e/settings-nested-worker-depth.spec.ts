import type { Page } from '@stablyai/playwright-test'
import { resolveNestedWorkerMaxDepth } from '../../src/shared/nested-worker-depth'
import type { SettingsNavigationTarget } from '../../src/renderer/src/lib/settings-navigation-types'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedWebClient
} from './helpers/paired-electron-client'
import { callPairedRuntime } from './helpers/paired-client-host-session'
import { expect, test } from './helpers/quirky-app'

const depthLabel = 'Nested worker depth'
const missingHost = 'scratch-owner-not-saved'

async function openSettings(page: Page, target: SettingsNavigationTarget): Promise<void> {
  await page.evaluate((next) => {
    const state = window.__store!.getState()
    state.openSettingsPage()
    state.openSettingsTarget(next)
  }, target)
  await expect(page.getByPlaceholder('Search settings')).toBeVisible()
}

function depthInput(page: Page) {
  return page.getByRole('spinbutton', { name: depthLabel, exact: true })
}

test.use({
  quirkyAppExtraEnv: {
    DO_NOT_TRACK: '1',
    QUIRKY_TELEMETRY_DISABLED: '1',
    QUIRKY_DIAGNOSTICS_DISABLED: '1'
  }
})

test('reads local depth and keeps an unavailable selected owner separate from local Settings', async ({
  quirkyPage: page
}) => {
  const currentDepth = resolveNestedWorkerMaxDepth(
    await page.evaluate(() => window.api.settings.get())
  )
  const input = depthInput(page)
  await openSettings(page, { pane: 'orchestration', repoId: null })
  await expect(input).toBeVisible()
  await expect(input).toHaveValue(String(currentDepth))

  const nesting = page.getByRole('switch', { name: 'Nest Workspaces', exact: true })
  const workspaceFolder = {
    pane: 'general',
    repoId: null,
    sectionId: 'general-workspace-nesting'
  } as const
  await openSettings(page, workspaceFolder)
  await expect(nesting).toBeVisible()

  // A stale deep link names a missing owner without enrolling or impersonating a host.
  const hostScope = { kind: 'environment', environmentId: missingHost } as const
  await openSettings(page, { ...workspaceFolder, hostScope })
  const picker = page.getByRole('combobox', { name: 'Host', exact: true })
  await expect(picker).toContainText(`${missingHost} (unavailable)`)
  await expect(page.locator('#general-workspace-nesting').getByRole('status')).toHaveText(
    /^Could not load this setting from /
  )
  await expect(nesting).toHaveCount(0)

  await openSettings(page, { pane: 'orchestration', repoId: null, hostScope })
  await expect(picker).toContainText(`${missingHost} (unavailable)`)
  await expect(page.getByText(/This setting applies to this computer\./)).toBeVisible()
  await expect(input).toHaveCount(1)
  await expect(input).toHaveValue(String(currentDepth))
})

test('does not offer a depth editor in the paired browser Settings renderer', async ({
  electronApp,
  quirkyPage
}) => {
  test.skip(process.env.QUIRKY_E2E_WEB_CLIENT !== '1', 'Requires the paired web build')
  const offer = await createRuntimeDesktopPairingOffer(quirkyPage)
  const client = await launchPairedWebClient(electronApp, offer, { waitForWorkspace: false })
  try {
    const { page } = client
    await page.waitForFunction(() => Boolean(window.__store))
    const environments = await page.evaluate(() => window.api.runtimeEnvironments.list())
    expect(environments).toHaveLength(1)
    const { settings } = await callPairedRuntime<{ settings: { nestWorkspaces: boolean } }>(
      page,
      environments[0].id,
      'settings.get',
      undefined
    )
    expect(typeof settings.nestWorkspaces).toBe('boolean')

    await openSettings(page, { pane: 'orchestration', repoId: null })
    await expect(page.locator('[data-settings-search-title="Agent Orchestration"]')).toBeVisible()
    await expect(depthInput(page)).toHaveCount(0)
    await expect(page.getByText(depthLabel, { exact: true })).toHaveCount(0)
    await page.getByPlaceholder('Search settings').fill(depthLabel)
    await expect(page.getByRole('button', { name: depthLabel, exact: true })).toHaveCount(0)
  } finally {
    await client.dispose()
  }
})
