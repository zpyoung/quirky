import type { Page } from '@stablyai/playwright-test'
import { resolveNestedWorkerMaxDepth } from '../../src/shared/nested-worker-depth'
import type { SettingsNavigationTarget } from '../../src/renderer/src/lib/settings-navigation-types'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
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

const quietEnvironment = {
  DO_NOT_TRACK: '1',
  QUIRKY_TELEMETRY_DISABLED: '1',
  QUIRKY_DIAGNOSTICS_DISABLED: '1'
}

test.use({ quirkyAppExtraEnv: quietEnvironment })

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

test('keeps depth on this computer when the Settings owner is a paired desktop host', async ({
  quirkyPage
}, testInfo) => {
  const hostName = 'Scratch Settings owner'
  const offer = await quirkyPage.evaluate(async () => {
    const pairing = await window.api.mobile.getRuntimePairingUrl({
      address: '127.0.0.1',
      reach: 'this-computer'
    })
    if (!pairing.available || !pairing.pairingUrl) {
      throw new Error('Could not mint the scratch loopback runtime pairing')
    }
    return { pairingUrl: pairing.pairingUrl }
  })
  const client = await launchPairedElectronClient(offer, testInfo, hostName, {
    extraEnv: quietEnvironment
  })
  try {
    const { page, environmentId } = client
    const { settings } = await callPairedRuntime<{ settings: { nestWorkspaces: boolean } }>(
      page,
      environmentId,
      'settings.get',
      undefined
    )
    expect(typeof settings.nestWorkspaces).toBe('boolean')
    expect(settings).not.toHaveProperty('nestedWorkerMaxDepth')

    const currentDepth = resolveNestedWorkerMaxDepth(
      await page.evaluate(() => window.api.settings.get())
    )
    await openSettings(page, {
      pane: 'orchestration',
      repoId: null,
      hostScope: { kind: 'environment', environmentId }
    })
    await expect(page.getByRole('combobox', { name: 'Host', exact: true })).toContainText(hostName)
    await expect(page.getByText(/This setting applies to this computer\./)).toBeVisible()
    const input = depthInput(page)
    await expect(input).toHaveCount(1)
    await expect(input).toHaveValue(String(currentDepth))
  } finally {
    await client.dispose()
  }
})
