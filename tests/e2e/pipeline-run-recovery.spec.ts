import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { NeedsYouSnapshotResult } from '../../src/shared/rpc-contract/needs-you-params'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import { interruptStageCheck, pipelinesDataDirectory } from './helpers/interrupted-stage-check'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { grantEveryDevice, setDeviceGrants } from './helpers/paired-device-grants'
import {
  launchPairedElectronClient,
  launchPairedWebClient,
  type RuntimeDesktopPairingOffer
} from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { capture, setTheme } from './helpers/plugin-agent-chat-steps'
import { expect, test } from './helpers/quirky-app'
import { linkPilot } from './helpers/run-history-pilot'
import {
  expectRunClosed,
  expectRunSays,
  openHostPipelines,
  openPhonePipelines,
  PIPELINES,
  pipelinesPanel
} from './helpers/waiting-run-panel'

const WORKSTREAMS = 'quirky.workstreams'
const PLUGINS = ['workstreams', 'pipelines'] as const
const projectKey = 'folder:pipeline-recovery'
const grants = {
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
    [PIPELINES]: [projectKey],
    [WORKSTREAMS]: [projectKey]
  })
}

const WAITING = 'Why this run is waiting'
const CUT_OFF = "This stage's check stopped before it saved a result."
const ASKED = 'This stage is waiting for an answer. Answer in Needs You.'
const RETRIED = 'Quirky ran the check again. Showing the current state.'
const APPROVAL = 'Discovery is waiting for your approval'

const created = z.object({ ok: z.literal(true), value: z.object({ id: z.string() }) })
const applied = z.object({ ok: z.literal(true), value: z.object({ runId: z.string() }) })
const details = z.object({
  ok: z.literal(true),
  value: z.object({
    run: z.object({ currentStageId: z.string().nullable() }),
    recovery: z.object({ items: z.array(z.object({ cause: z.string(), text: z.string() })) })
  })
})

type CallTool = (pluginKey: string, name: string, input: object) => Promise<unknown>

async function startFeature(call: CallTool): Promise<string> {
  const { id } = created.parse(
    await call(WORKSTREAMS, 'workstreams_create', {
      name: 'Goal for the week',
      goal: 'Show one goal for the week at the top of every day.',
      launchOrchestrator: false,
      liaisonEnabled: false
    })
  ).value
  return applied.parse(
    await call(PIPELINES, 'runs_apply', {
      operationId: 'recovery-feature',
      scopeId: id,
      pipelineId: 'feature'
    })
  ).value.runId
}

async function readRun(call: CallTool, runId: string) {
  const { run, recovery } = details.parse(await call(PIPELINES, 'runs_get', { runId })).value
  return { stageId: run.currentStageId, waitsOn: recovery.items.map(({ text }) => text) }
}

/** `runs_get` as the command line on this host calls it. */
async function approvePlugins(host: HeadlessPairedRuntimeHost): Promise<CallTool> {
  const list = async (pluginKey: string) =>
    (
      await host.client.call<
        { pluginKey: string; consentFingerprint?: string; generation?: string }[]
      >('plugins.list')
    ).result.find((plugin) => plugin.pluginKey === pluginKey)
  for (const pluginKey of [WORKSTREAMS, PIPELINES]) {
    await host.client.call('plugins.consent', {
      pluginKey,
      reviewedFingerprint: (await list(pluginKey))?.consentFingerprint,
      decision: 'approve'
    })
  }
  return async (pluginKey, name, input) =>
    (
      await host.client.call('plugins.tools', {
        pluginKey,
        generation: (await list(pluginKey))?.generation,
        request: { method: 'call', projectKey, name, input }
      })
    ).result
}

async function openApprovals(phone: PairedMobileClient) {
  const { items } = await phone.call<NeedsYouSnapshotResult>('needsYou.snapshot')
  return items.filter(({ originalText }) => originalText.includes(APPROVAL))
}

test('a check a restart cut off is retried once by three devices, and every surface ends the same', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(600_000)
  const base = await mkdtemp(join(tmpdir(), 'pipeline-recovery-'))
  const cleanups = [() => rm(base, { recursive: true, force: true })]
  try {
    const roots: string[] = []
    for (const name of PLUGINS) {
      roots.push((await buildIssuePilot(base, name)).root)
    }
    const host = await launchHeadlessPairedRuntimeHost({
      pinnedServePort: true,
      initialSettings: { pluginSystemEnabled: true, devPluginPaths: roots },
      extraEnv: grants
    })
    cleanups.push(host.dispose)
    const call = await approvePlugins(host)
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    await host.client.call('terminal.create', {
      worktree: `path:${testRepoPath}`,
      title: 'Recovery workspace'
    })
    const runId = await startFeature(call)
    const offer = async (scope: 'mobile' | 'runtime') =>
      (
        await host.client.call<RuntimeDesktopPairingOffer>('pairing.createOffer', {
          scope,
          address: '127.0.0.1',
          rotate: true
        })
      ).result

    const desktop = await launchPairedElectronClient(host.offer, testInfo, 'recovery desktop')
    cleanups.push(desktop.dispose)
    // The desktop's process holds the browser window, so it outlives the host's restart.
    const browser = await launchPairedWebClient(desktop.app, await offer('runtime'))
    cleanups.push(browser.dispose)
    // The host's own client and the desktop share a pairing. A browser adds its code and its key.
    await grantEveryDevice(host, PIPELINES, [projectKey], 3)
    const onDesktop = await openHostPipelines(desktop.page)
    const inBrowser = await openHostPipelines(browser.page)
    for (const panel of [onDesktop, inBrowser]) {
      await expectRunSays(panel, 'Discovery · ')
      await expect(panel.getByText(WAITING)).toHaveCount(0)
    }

    await host.restartServeProcess({
      betweenProcesses: () =>
        interruptStageCheck(pipelinesDataDirectory(host.userDataDir), runId, 'discovery')
    })
    const phone = pairMobileClient(await offer('mobile'))
    cleanups.push(async () => phone.dispose())
    await grantEveryDevice(host, PIPELINES, [projectKey], 4)
    const phonePage = await openPhonePipelines(host.app, phone)
    const panels = [onDesktop, inBrowser, pipelinesPanel(phonePage)]
    for (const panel of panels) {
      await expectRunSays(panel, CUT_OFF)
      await expect(panel.getByText('Stop this run from the computer it runs on.')).toBeVisible()
    }
    expect((await readRun(call, runId)).waitsOn).toEqual([CUT_OFF])
    expect(await openApprovals(phone)).toEqual([])
    await capture(phonePage, testInfo, 'pipeline-recovery-phone')

    await Promise.all(
      panels.map((panel) =>
        panel.getByRole('button', { name: 'Run the check again' }).dispatchEvent('click')
      )
    )
    const notices = panels.map((panel) => panel.locator('.run-recovery-notice'))
    for (const notice of notices) {
      await expect(notice).toBeVisible({ timeout: 30_000 })
    }
    const outcomes = await Promise.all(notices.map((notice) => notice.textContent()))
    expect(outcomes.filter((text) => text === RETRIED)).toHaveLength(1)
    for (const panel of panels) {
      await expectRunSays(panel, ASKED)
    }
    expect((await readRun(call, runId)).waitsOn).toEqual([ASKED])
    await capture(desktop.page, testInfo, 'pipeline-recovery-paired-desktop')
    await capture(browser.page, testInfo, 'pipeline-recovery-browser')

    const [approval, duplicate] = await openApprovals(phone)
    expect(duplicate).toBeUndefined()
    expect(
      await phone.request('needsYou.answer', {
        itemId: approval?.id,
        optionId: 'approve',
        surface: 'phone'
      })
    ).toMatchObject({ ok: true })
    // Workstreams and Pipelines each take the answer on a 60 s tick.
    await expect
      .poll(() => readRun(call, runId), { timeout: 180_000, intervals: [1000, 2000] })
      .toEqual({ stageId: 'tech-spec', waitsOn: [] })
    for (const panel of panels) {
      await expectRunSays(panel, 'Discovery · passed · approved by you, not verified')
      await expect(panel.getByText(WAITING)).toHaveCount(0)
    }
    expect(await openApprovals(phone)).toEqual([])

    await setDeviceGrants(host, {})
    for (const panel of panels) {
      await expectRunClosed(panel, 'You no longer have access to this run.')
      await expect(panel.locator('main')).not.toContainText(runId)
    }
  } finally {
    for (const cleanup of cleanups.toReversed()) {
      await cleanup()
    }
  }
})

test.describe('on the computer that runs the work', () => {
  test.use({ quirkyAppExtraEnv: grants })

  test('says why a run waits, retries the check and leaves the answer to one Needs You card', async ({
    quirkyPage: page,
    electronApp,
    registerPostElectronShutdownCleanup
  }, testInfo) => {
    test.setTimeout(300_000)
    const base = await mkdtemp(join(tmpdir(), 'pipeline-recovery-'))
    registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
    for (const name of PLUGINS) {
      await linkPilot(page, (await buildIssuePilot(base, name)).root)
      await page.evaluate(async (pluginKey) => {
        const plugin = (await window.api.plugins.list()).find(
          (entry) => entry.pluginKey === pluginKey
        )
        if (!plugin?.consentFingerprint) {
          throw new Error(`Missing plugin: ${pluginKey}`)
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: plugin.consentFingerprint,
          decision: 'approve'
        })
      }, `quirky.${name}`)
    }
    const call: CallTool = (pluginKey, name, input) =>
      page.evaluate(
        ({ pluginKey, ...request }) =>
          window.api.plugins.invokeCommand({
            pluginKey,
            commandId: 'tools.dispatch',
            args: { method: 'call', ...request }
          }),
        { pluginKey, projectKey, name, input }
      )
    const runId = await startFeature(call)
    const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    interruptStageCheck(pipelinesDataDirectory(userDataDir), runId, 'discovery')

    await electronApp.evaluate(({ BrowserWindow }, pluginKey) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
        pluginKey,
        panelId: 'pipelines'
      })
    }, PIPELINES)
    const panel = pipelinesPanel(page)
    const captureThemes = async (name: string, text: string) => {
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme)
        // A theme change reloads the panel, which closes the opened run.
        await expect(panel.locator('html')).toHaveClass(theme)
        await expectRunSays(panel, text)
        await panel.getByText(WAITING).scrollIntoViewIfNeeded()
        await capture(page, testInfo, `${name}-${theme}`)
      }
    }
    await captureThemes('pipeline-recovery-check-cut-off', CUT_OFF)
    await expect(panel.getByRole('button', { name: 'Stop pipeline' })).toBeEnabled()
    await panel.getByRole('button', { name: 'Run the check again' }).dispatchEvent('click')
    await expect(panel.locator('.run-recovery-notice')).toHaveText(RETRIED, { timeout: 30_000 })
    await page.locator('[data-rail-tool="needs-you"]').click()
    const card = page
      .getByTestId('needs-you-panel')
      .locator('[data-needs-you-row]')
      .filter({ hasText: APPROVAL })
    await expect(card).toHaveCount(1, { timeout: 15_000 })
    await panel.getByRole('button', { name: 'Check again', exact: true }).dispatchEvent('click')
    await expect(panel.locator('.run-recovery-notice')).toHaveText(
      'Quirky checked this again. Showing the current state.',
      { timeout: 30_000 }
    )
    await expect(card).toHaveCount(1)
    await captureThemes('pipeline-recovery-question', ASKED)

    await panel.getByRole('button', { name: 'Stop pipeline' }).dispatchEvent('click')
    await expect(card).toHaveCount(0, { timeout: 30_000 })
    await expect(panel.getByText(WAITING)).toHaveCount(0)
  })
})
