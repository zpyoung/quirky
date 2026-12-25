import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { buildLiveRunProvider } from './helpers/live-run-provider'
import { waitForPairedClientWorktree } from './helpers/paired-client-host-session'
import { setDeviceProjects, setEveryDeviceProjects } from './helpers/paired-device-grants'
import {
  createDesktopMobilePairingOffer,
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient,
  launchPairedWebClient
} from './helpers/paired-electron-client'
import {
  DEMO_PROJECT,
  followDemoRun,
  openDemoRun,
  openPipelineRuns,
  seedDemoProject,
  setSeen
} from './helpers/paired-live-run-clients'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { capture } from './helpers/plugin-agent-chat-steps'
import { expect, test } from './helpers/quirky-app'
import {
  adjustRun,
  approvePlugin,
  linkAndApprove,
  releaseWithout
} from './helpers/run-history-panels'
import { buildPilot } from './helpers/run-history-pilot'

const history = 'lab.run-history'
const pipelines = 'quirky.pipelines'
const scopes = {
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
    [history]: [DEMO_PROJECT],
    [pipelines]: [DEMO_PROJECT]
  })
}
const NOT_SHARED = 'The computer isn’t sharing this project’s runs with your device.'

let demo: { repo: string; id: string }
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: scopes,
  profileSetup: {
    prepare: async (directory) => {
      demo = await seedDemoProject(directory)
    }
  }
})

const openWorkspace = (page: Page, workspace: string, environmentId?: string) =>
  page.evaluate(
    ({ workspace, environmentId }) => {
      const state = window.__store?.getState()
      state?.setActiveView('terminal')
      state?.setActiveWorktree(workspace, environmentId ? `runtime:${environmentId}` : undefined)
    },
    { workspace, environmentId }
  )

test('a browser, a desktop and a phone agree on one update of a run, and lose it together', async ({
  electronApp,
  quirkyPage: host,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  test.setTimeout(300_000)
  const base = await mkdtemp(join(tmpdir(), 'paired-live-run-'))
  const { repo } = demo
  registerPostElectronShutdownCleanup(async () => {
    await rm(base, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  })
  const provider = await buildLiveRunProvider(base, true)
  await linkAndApprove(host, provider, pipelines)
  await linkAndApprove(host, (await buildPilot(base)).root, history)
  await host.evaluate(
    (worktree) =>
      window.api.runtime.call({
        method: 'terminal.create',
        params: { worktree, title: 'Demo workspace' }
      }),
    `path:${repo}`
  )

  const web = await launchPairedWebClient(electronApp, await createRuntimeDesktopPairingOffer(host))
  const desktop = await launchPairedElectronClient(
    await createRuntimeDesktopPairingOffer(host),
    testInfo,
    'paired pipeline runs'
  )
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(host))
  await setEveryDeviceProjects(electronApp, history, [DEMO_PROJECT])
  const onPhone = followDemoRun(phone, demo.id)
  try {
    for (const [page, environmentId] of [
      [web.page, undefined],
      [desktop.page, desktop.environmentId]
    ] as const) {
      await setSeen(page, 'visible')
      await waitForPairedClientWorktree(page, demo.id)
      await openWorkspace(page, demo.id, environmentId)
    }
    const inBrowser = await openDemoRun(web.page)
    const onDesktop = await openDemoRun(desktop.page)
    const dialogs = [inBrowser, onDesktop]
    for (const dialog of dialogs) {
      await expect(dialog).toContainText('In progress', { timeout: 30_000 })
      await expect(dialog).toContainText('2.30')
      await expect(dialog).toContainText(/Update 1, read at/)
    }

    await adjustRun(host, DEMO_PROJECT, { finished: true })
    for (const dialog of dialogs) {
      await expect(dialog).toContainText('Completed, and every required check passed')
      await expect(dialog).toContainText('c0ffee12c0ff')
      await expect(dialog.getByRole('status')).toContainText('Completed')
    }

    // A late cost arrives by itself, and is no news to read out.
    const announced = await inBrowser.getByRole('status').evaluateHandle((status) => {
      const seen: string[] = []
      new MutationObserver(() => seen.push(status.textContent ?? '')).observe(status, {
        childList: true,
        subtree: true,
        characterData: true
      })
      return seen
    })
    await adjustRun(host, DEMO_PROJECT, { micros: '4500000' })
    for (const dialog of dialogs) {
      await expect(dialog).toContainText('4.50')
      await expect(dialog).toContainText(/Update 3, read at/)
      await expect(dialog).not.toContainText('2.30')
    }
    expect(await announced.jsonValue()).toEqual([])
    await expect
      .poll(() => onPhone.run(), { timeout: 30_000 })
      .toMatchObject({ delivery: 'verified', revision: 3, cost: { micros: '4500000' } })

    for (const [method, params] of [
      ['plugins.invokeCommand', { pluginKey: pipelines, commandId: 'adjust' }],
      ['plugins.setEnabled', { pluginKey: pipelines, enabled: false }],
      ['plugins.grantProjects', { pluginKey: pipelines, projectKeys: [] }]
    ] as const) {
      expect(await phone.request(method, params), method).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
    expect(onPhone.run()).toMatchObject({ revision: 3 })

    await web.page.keyboard.press('Enter')
    const run = inBrowser.getByRole('button', { name: /Delivery of run_demo/ })
    await expect(run).toBeFocused()
    await expect(run).toContainText('Completed · 1 of 1 stages done')
    await web.page.keyboard.press('Enter')
    await expect(inBrowser).toContainText('4.50')

    for (const theme of ['light', 'dark'] as const) {
      await desktop.page.evaluate(
        (theme) => window.__store?.getState().updateSettings({ theme }),
        theme
      )
      await expect(desktop.page.locator('html')).toHaveClass(
        theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/
      )
      await capture(desktop.page, testInfo, `paired-live-run-desktop-${theme}`)
    }
    await web.page.setViewportSize({ width: 420, height: 800 })
    expect(await inBrowser.evaluate((shown) => shown.scrollWidth <= shown.clientWidth)).toBe(true)
    await capture(web.page, testInfo, 'paired-live-run-narrow-browser')

    // The browser and the phone go out of sight, and lose their grant before they come back.
    await setSeen(web.page, 'hidden')
    onPhone.follower.pause()
    await expect(inBrowser.getByRole('status')).toContainText('Reconnecting')
    await setEveryDeviceProjects(electronApp, history, [])
    await adjustRun(host, DEMO_PROJECT, { micros: '5100000' })
    await expect(onDesktop.getByRole('status')).toContainText(NOT_SHARED, { timeout: 30_000 })
    await setSeen(web.page, 'visible')
    onPhone.follower.resume()
    await expect(inBrowser.getByRole('status')).toContainText(NOT_SHARED, { timeout: 30_000 })
    await expect
      .poll(() => onPhone.state(), { timeout: 30_000 })
      .toEqual({ status: 'closed', reason: 'revoked' })
    for (const dialog of dialogs) {
      await expect(dialog).not.toContainText('run_demo')
      await expect(dialog).not.toContainText('Completed')
      await expect(dialog).not.toContainText(/4\.50|5\.10/)
    }
    await capture(web.page, testInfo, 'paired-live-run-revoked')
  } finally {
    onPhone.follower.release()
    phone.dispose()
    await desktop.dispose()
    await web.dispose()
  }
})

test('a paired browser loses the costs once a new Pipelines version stops sharing them', async ({
  electronApp,
  quirkyPage: host,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  test.setTimeout(300_000)
  const base = await mkdtemp(join(tmpdir(), 'paired-live-run-replaced-'))
  const { repo } = demo
  registerPostElectronShutdownCleanup(async () => {
    await rm(base, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  })
  const provider = await buildLiveRunProvider(base, true)
  await linkAndApprove(host, provider, pipelines)
  await linkAndApprove(host, (await buildPilot(base)).root, history)
  await host.evaluate(
    (worktree) => window.api.runtime.call({ method: 'terminal.create', params: { worktree } }),
    `path:${repo}`
  )
  const web = await launchPairedWebClient(electronApp, await createRuntimeDesktopPairingOffer(host))
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(host))
  await setEveryDeviceProjects(electronApp, history, [DEMO_PROJECT])
  try {
    const { page } = web
    await setSeen(page, 'visible')
    await waitForPairedClientWorktree(page, demo.id)
    await openWorkspace(page, demo.id)
    const dialog = await openDemoRun(page)
    await expect(dialog).toContainText('2.30', { timeout: 30_000 })

    await releaseWithout(host, provider, 'run-cost')
    await expect(dialog).not.toContainText('2.30', { timeout: 30_000 })
    await approvePlugin(host, pipelines)

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    const reopened = await openDemoRun(page)
    await expect(reopened).toContainText('Not shared with this device', { timeout: 30_000 })
    await expect(reopened).toContainText('In progress')
    await expect(reopened).not.toContainText('2.30')
    await capture(page, testInfo, 'paired-live-run-costs-withheld')

    const onPhone = followDemoRun(phone, demo.id)
    try {
      await expect
        .poll(() => onPhone.run(), { timeout: 30_000 })
        .toMatchObject({ delivery: 'running', sources: { cost: 'withheld' } })
      expect(onPhone.held()).not.toContain('2300000')
    } finally {
      onPhone.follower.release()
    }
  } finally {
    phone.dispose()
    await web.dispose()
  }
})

for (const isLive of [true, false]) {
  const name = isLive
    ? 'a paired desktop says when its host is away, and catches up after the host restarts'
    : 'a paired desktop explains a host whose Pipelines has no live runs'
  // oxlint-disable-next-line no-empty-pattern -- Playwright requires a destructured first argument
  test(name, async ({}, testInfo) => {
    test.setTimeout(300_000)
    const base = await mkdtemp(join(tmpdir(), 'paired-live-run-host-'))
    let project = { repo: '', id: '' }
    const plugins = [await buildLiveRunProvider(base, isLive), (await buildPilot(base)).root]
    const host = await launchHeadlessPairedRuntimeHost({
      pairingScope: 'runtime',
      pinnedServePort: true,
      initialSettings: { pluginSystemEnabled: true, devPluginPaths: plugins },
      extraEnv: scopes,
      prepareProfile: async (directory) => {
        project = await seedDemoProject(directory)
      }
    })
    try {
      const { result: listed } =
        await host.client.call<{ pluginKey: string; consentFingerprint?: string }[]>('plugins.list')
      for (const pluginKey of [pipelines, history]) {
        await host.client.call('plugins.consent', {
          pluginKey,
          reviewedFingerprint: listed.find((entry) => entry.pluginKey === pluginKey)
            ?.consentFingerprint,
          decision: 'approve'
        })
      }
      await host.client.call('terminal.create', { worktree: `path:${project.repo}` })
      const client = await launchPairedElectronClient(host.offer, testInfo, 'paired run host')
      try {
        const { page, environmentId } = client
        await setDeviceProjects(host, history, [DEMO_PROJECT])
        await setSeen(page, 'visible')
        await waitForPairedClientWorktree(page, project.id)
        await openWorkspace(page, project.id, environmentId)
        if (!isLive) {
          const dialog = await openPipelineRuns(page)
          await expect(dialog.getByRole('status')).toContainText(NOT_SHARED, { timeout: 30_000 })
          await expect(dialog).not.toContainText('run_demo')
          await capture(page, testInfo, 'paired-live-run-older-provider')
          return
        }
        const dialog = await openDemoRun(page)
        await expect(dialog).toContainText('2.30', { timeout: 30_000 })
        await host.restartServeProcess({
          betweenProcesses: async () => {
            await expect(dialog.getByRole('status')).toContainText('Reconnecting', {
              timeout: 45_000
            })
            await capture(page, testInfo, 'paired-live-run-host-away')
          }
        })
        await expect(dialog.getByRole('status')).not.toContainText('Reconnecting', {
          timeout: 60_000
        })
        await host.client.call('plugins.invokeCommand', {
          pluginKey: pipelines,
          commandId: 'adjust',
          args: { projectKey: DEMO_PROJECT, finished: true }
        })
        await expect(dialog).toContainText('Completed, and every required check passed', {
          timeout: 30_000
        })
        await expect(dialog).toContainText(/Update 2, read at/)
      } finally {
        await client.dispose()
      }
    } finally {
      await host.dispose()
      await rm(project.repo, { recursive: true, force: true })
      await rm(base, { recursive: true, force: true })
    }
  })
}
