import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, type ElectronApplication } from '@stablyai/playwright-test'
import {
  findTransport,
  getRuntimeMetadataPath,
  type RuntimeMetadata
} from '../../src/shared/runtime-bootstrap'
import { getE2ECompletedOnboardingProfile } from './helpers/e2e-completed-onboarding-profile'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './helpers/electron-home-isolation'
import { getQuirkyElectronLaunchArgs } from './helpers/electron-launch-args'
import { closeElectronAppForE2E } from './helpers/electron-process-shutdown'
import { callPairedRuntime } from './helpers/paired-client-host-session'
import { launchPairedWebClient } from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const run = promisify(execFile)
const depthLabel = 'Nested worker depth'
const hostNesting = false

async function expectLoopbackListener(endpoint: URL, pid: number): Promise<void> {
  expect(endpoint.hostname).toBe('127.0.0.1')
  const { stdout } = await run('ss', ['-Hltnp', `sport = :${endpoint.port}`])
  const listeners = stdout.trim().split('\n')
  expect(listeners).toHaveLength(1)
  expect(listeners[0].trim().split(/\s+/)[3]).toBe(endpoint.host)
  expect(listeners[0]).toContain(`pid=${pid},`)
  console.info(
    `[paired-web-settings] kernel listener is ${endpoint.host}, owned by scratch desktop`
  )
}

test('renders Settings on its paired owner without a local nesting fallback or a depth editor', async () => {
  test.skip(process.env.QUIRKY_E2E_WEB_CLIENT !== '1', 'Requires the paired web build')
  test.skip(!process.env.CI || process.platform !== 'linux', 'Uses the hosted Linux socket table')
  const profileDir = await mkdtemp(join(tmpdir(), 'quirky-paired-web-settings-'))
  let app: ElectronApplication | undefined
  try {
    const profile = getE2ECompletedOnboardingProfile()
    await writeFile(
      join(profileDir, 'quirky-data.json'),
      JSON.stringify({
        ...profile,
        settings: { ...profile.settings, nestWorkspaces: hostNesting, nestedWorkerMaxDepth: 5 }
      })
    )
    const isolation = createElectronHomeIsolation({
      inheritedEnv: process.env,
      launchEnv: {},
      extraEnv: {},
      userDataDir: profileDir
    })
    // The generic E2E user-data flag deliberately starts on all interfaces. Use the normal desktop bind policy.
    const {
      QUIRKY_E2E_USER_DATA_DIR: _e2eUserData,
      ELECTRON_RUN_AS_NODE: _runAsNode,
      ...isolatedEnv
    } = isolation.env
    app = await electron.launch({
      args: getQuirkyElectronLaunchArgs(join(process.cwd(), 'out', 'main', 'index.js'), false),
      env: {
        ...isolatedEnv,
        NODE_ENV: 'development',
        QUIRKY_DEV_USER_DATA_PATH: profileDir,
        QUIRKY_E2E_HEADLESS: '1',
        QUIRKY_E2E_HEADFUL: '0',
        DO_NOT_TRACK: '1',
        QUIRKY_TELEMETRY_DISABLED: '1',
        QUIRKY_DIAGNOSTICS_DISABLED: '1'
      }
    })
    const paths = await app.evaluate(({ app: desktop }) => ({
      home: desktop.getPath('home'),
      userData: desktop.getPath('userData')
    }))
    assertElectronResolvedIsolatedHome(paths.home, isolation)
    expect(paths.userData).toBe(profileDir)
    const desktop = await app.firstWindow()
    await desktop.waitForFunction(() => window.__store?.getState().workspaceSessionReady === true)
    expect(
      await desktop.evaluate(async () => {
        const { nestWorkspaces, nestedWorkerMaxDepth } = await window.api.settings.get()
        return { nestWorkspaces, nestedWorkerMaxDepth }
      })
    ).toEqual({ nestWorkspaces: hostNesting, nestedWorkerMaxDepth: 5 })

    const metadata: RuntimeMetadata = JSON.parse(
      await readFile(getRuntimeMetadataPath(profileDir), 'utf8')
    )
    expect(metadata.pid).toBe(app.process().pid)
    const listener = findTransport(metadata, 'websocket')
    if (!listener) {
      throw new Error('Scratch desktop has no live WebSocket metadata')
    }
    const endpoint = new URL(listener.endpoint)
    await expectLoopbackListener(endpoint, metadata.pid)
    const offer = await desktop.evaluate(async () => {
      const result = await window.api.mobile.getRuntimePairingUrl({
        address: '127.0.0.1',
        reach: 'this-computer'
      })
      if (!result.available || !result.pairingUrl || !result.webClientUrl) {
        throw new Error('Scratch desktop did not mint a this-computer web pairing offer')
      }
      return { pairingUrl: result.pairingUrl, webClientUrl: result.webClientUrl }
    })
    expect(new URL(offer.webClientUrl).host).toBe(endpoint.host)
    await expectLoopbackListener(endpoint, metadata.pid)
    const client = await launchPairedWebClient(app, offer, { waitForWorkspace: false })
    try {
      const { page } = client
      const settingsButton = page.getByRole('button', { name: 'Settings', exact: true })
      const account = page.getByRole('button', { name: 'Account', exact: true })
      const refusal = page.getByText('Quirky refused this browser', { exact: true })
      await expect(settingsButton.or(account).or(refusal).first()).toBeVisible({ timeout: 20_000 })
      await expect(refusal).not.toBeVisible()
      await waitForSessionReady(page)
      expect(new URL(page.url()).host).toBe(endpoint.host)
      const environments = await page.evaluate(() => window.api.runtimeEnvironments.list())
      expect(environments).toHaveLength(1)
      const [owner] = environments
      const denial = await page.evaluate(
        (selector) =>
          window.api.runtimeEnvironments.call({ selector, method: 'avatar.state', params: {} }),
        owner.id
      )
      expect(denial).toMatchObject({
        ok: false,
        error: { code: 'unauthorized', data: { reason: 'caller_not_allowed' } }
      })
      const status = await callPairedRuntime<{ runtimeId: string }>(
        page,
        owner.id,
        'status.get',
        undefined
      )
      expect(status.runtimeId).toBe(metadata.runtimeId)
      const { settings } = await callPairedRuntime<{ settings: { nestWorkspaces: boolean } }>(
        page,
        owner.id,
        'settings.get',
        undefined
      )
      expect(settings.nestWorkspaces).toBe(hostNesting)
      expect(settings).not.toHaveProperty('nestedWorkerMaxDepth')
      expect(await page.evaluate(() => window.api.settings.getSync()?.nestWorkspaces)).toBe(
        !hostNesting
      )
      console.info(
        '[paired-web-settings] exact scratch owner verified; browser fallback differs from its settings'
      )

      if (await settingsButton.isVisible()) {
        await settingsButton.click()
      } else {
        await account.click()
        await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
      }
      const search = page.getByPlaceholder('Search settings')
      await expect(search).toBeVisible()
      await expect(page.getByRole('combobox', { name: 'Host', exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: 'Remote Quirky Servers', exact: true }).click()
      const hostChoice = page.getByRole('combobox', { name: 'New projects open on', exact: true })
      await expect(hostChoice).toBeEnabled()
      if ((await hostChoice.innerText()).trim() !== owner.name) {
        await hostChoice.click()
        await page.getByRole('option', { name: owner.name, exact: true }).click()
        const switchDialog = page.getByRole('dialog', { name: 'Switch Server' })
        await switchDialog.getByRole('button', { name: 'Switch', exact: true }).click()
        await expect(switchDialog).toBeHidden()
        console.info(
          '[paired-web-settings] selected the paired owner through normal browser Settings'
        )
      }
      await expect(hostChoice).toHaveText(owner.name)
      await search.fill('Nest Workspaces')
      await page.getByRole('option', { name: /^Nest Workspaces\b/ }).click()
      const nesting = page.getByRole('switch', { name: 'Nest Workspaces', exact: true })
      await expect(nesting).toBeVisible()
      await expect(nesting).not.toBeChecked()
      await search.clear()
      await page.getByRole('button', { name: 'Orchestration', exact: true }).click()
      await expect(page.locator('[data-settings-search-title="Agent Orchestration"]')).toBeVisible()
      await expect(page.getByRole('spinbutton', { name: depthLabel, exact: true })).toHaveCount(0)
      await expect(page.getByText(depthLabel, { exact: true })).toHaveCount(0)
      await search.fill(depthLabel)
      await expect(
        page.getByRole('status').filter({ hasText: `No settings match “${depthLabel}”` })
      ).toBeVisible()
      await expect(refusal).not.toBeVisible()
      await expectLoopbackListener(endpoint, metadata.pid)
      console.info(
        '[paired-web-settings] rendered owner nesting and Orchestration; depth absent in pane and search'
      )
    } finally {
      await client.dispose()
    }
  } finally {
    if (app) {
      await closeElectronAppForE2E(app, { cleanupDaemonsForUserDataDir: profileDir })
    }
    await rm(profileDir, { recursive: true, force: true })
  }
})
