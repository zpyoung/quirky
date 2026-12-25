import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { composeResourceView } from '../../src/packages/plugin-sdk/resource-view-composition'
import { RUN_COST_VIEW } from '../../src/packages/plugin-sdk/resource-views-fixtures'
import type {
  ResourceViewEntries,
  ResourceViewOpenAnswer
} from '../../src/shared/plugins/resource-view-review'
import { runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { buildLiveRunProvider } from './helpers/live-run-provider'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import { waitForPairedClientWorktree } from './helpers/paired-client-host-session'
import { setEveryDeviceProjects } from './helpers/paired-device-grants'
import {
  createDesktopMobilePairingOffer,
  createRuntimeDesktopPairingOffer,
  launchPairedWebClient
} from './helpers/paired-electron-client'
import { DEMO_PROJECT, DEMO_RUN, seedDemoProject, setSeen } from './helpers/paired-live-run-clients'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { capture } from './helpers/plugin-agent-chat-steps'
import { expectPhase, livePart, openLiveHome, pinSaved } from './helpers/project-home-panel'
import {
  capturePanel,
  press,
  resources,
  runResources,
  savedIn
} from './helpers/project-resources-profile'
import { expect } from './helpers/quirky-app'
import {
  adjustRun,
  approvePlugin,
  linkAndApprove,
  releaseWithout
} from './helpers/run-history-panels'
import { buildPilot } from './helpers/run-history-pilot'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

const history = 'lab.run-history'
const pipelines = 'quirky.pipelines'
const { title } = RUN_COST_VIEW
const definition = {
  ...RUN_COST_VIEW,
  sources: RUN_COST_VIEW.sources.map((source) => ({ ...source, key: DEMO_RUN }))
}
const WORDS = {
  missing: 'Not available',
  sample: 'Sample',
  yes: 'Yes',
  no: 'No',
  hiddenRows: (count: number) => `${count} more`
}

let demo: { repo: string; id: string }
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [history]: [DEMO_PROJECT],
      [pipelines]: [DEMO_PROJECT],
      [resources]: [DEMO_PROJECT]
    })
  },
  profileSetup: {
    prepare: async (directory) => {
      demo = await seedDemoProject(directory)
    }
  }
})

async function openSavedViews(page: Page) {
  await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Saved views', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

/** Saves a reference to the saved view in Project Resources, and opens the view from it. */
async function saveToResources(page: Page, testInfo: TestInfo) {
  const dialog = await openSavedViews(page)
  await dialog.getByRole('button', { name: title }).click()
  await expect(dialog).toContainText('$2.30', { timeout: 30_000 })
  const save = dialog.getByRole('button', { name: 'Save to Project Resources', exact: true })
  await expect(save).toBeVisible()
  await capture(page, testInfo, 'resource-view-save-to-resources')
  await save.click()
  const frame = page.frameLocator('iframe[title="Project Resources"]')
  await expect(frame.locator('#review [name="title"]')).toHaveValue(title, { timeout: 30_000 })
  await expect(frame.locator('#review [name="project"]')).toHaveValue(DEMO_PROJECT)
  expect(await savedIn(page, DEMO_PROJECT)).toEqual([])
  await press(frame, 'Save')
  await expect(frame.locator('#review [role="status"]')).toHaveText('Saved.')
  await press(frame, 'Close')
  await expect(page.locator('iframe[title="Project Resources"]')).toHaveCount(0)
  const saved = await savedIn(page, DEMO_PROJECT)
  expect(saved).toMatchObject([{ source: { kind: 'record', name: title } }])
  const close = async () => {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  await close()
  const reference = { projectKey: DEMO_PROJECT, id: saved[0]?.id }
  expect(await runResources(page, 'resources.open', reference)).toMatchObject({
    ok: true,
    value: { opened: true }
  })
  await expect(dialog).toContainText('$2.30', { timeout: 30_000 })
  await expect(dialog.getByRole('button', { name: 'Remove view' })).toBeVisible()
  await close()
}

/** Pins the reviewed view, which shows only what Project Resources may read of it as well. */
async function pinToProjectHome(page: Page) {
  for (const saved of await savedIn(page, DEMO_PROJECT)) {
    await pinSaved(page, DEMO_PROJECT, saved)
  }
  const home = await openLiveHome(page, 'Demo')
  await expect(home.locator('[data-pin]')).toContainText(title)
  await expectPhase(page, home, 'live')
  await expect(livePart(home)).toContainText('0 / 1')
  await expect(livePart(home)).toContainText('View version 1')
  await expect(livePart(home)).toContainText('Not shared here: cost.micros')
  await expect(livePart(home)).not.toContainText('2.30')
  await capturePanel(page, home, 'project-home-reviewed-view')
}

/** The pin stays when its view is removed, and shows nothing more of it. */
async function expectRemovedInProjectHome(page: Page) {
  const home = await openLiveHome(page, 'Demo')
  await expectPhase(page, home, 'unavailable')
  await expect(livePart(home)).toContainText("This view was removed or isn't shared here.")
  await expect(livePart(home)).not.toContainText('0 / 1')
  await expect(home.locator('[data-pin]')).toContainText(title)
}

test('a view that an agent proposed in its chat is kept only once the owner saves it, and loses what is revoked on every client', async ({
  electronApp,
  quirkyPage: page,
  claudeStub,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  test.setTimeout(420_000)
  const base = await mkdtemp(join(tmpdir(), 'resource-view-'))
  const { repo, id: workspace } = demo
  registerPostElectronShutdownCleanup(async () => {
    await rm(base, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  })
  const provider = await buildLiveRunProvider(base, true)
  await linkAndApprove(page, provider, pipelines)
  await linkAndApprove(page, (await buildPilot(base)).root, history)
  await linkAndApprove(page, (await buildIssuePilot(base, 'project-resources')).root, resources)
  await page.evaluate(
    (worktree) => window.api.runtime.call({ method: 'terminal.create', params: { worktree } }),
    `path:${repo}`
  )
  await page.evaluate(
    async ({ workspace, command }) => {
      const state = window.__store?.getState()
      await state?.updateSettings({
        defaultTuiAgent: 'claude',
        agentCmdOverrides: { claude: command }
      })
      state?.setActiveView('terminal')
      state?.setActiveWorktree(workspace)
    },
    { workspace, command: buildFakeAgentCommandOverride(claudeStub.command) }
  )

  await setSeen(page, 'visible')

  const stubDir = dirname(claudeStub.launchLog)
  await writeFile(join(stubDir, 'visual-cli'), resolve('out/cli/index.js'))
  const call = (name: string, input: object) => {
    const args = ['--project', DEMO_PROJECT, '--input', JSON.stringify(input)]
    return ['plugin', 'call', history, name, ...args]
  }
  await writeFile(
    join(stubDir, 'prepared-command.json'),
    JSON.stringify(call('resource_view_preview', { definition }))
  )
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const savedForAgents = async () =>
    (await runCompiledQuirkyCli(userDataDir, [...call('resource_views_list', {}), '--json'])).json

  const sessionId = await createChatOnHost(page, workspace)
  const readTabId = () =>
    page.evaluate(
      ({ workspace, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[workspace]?.find((tab) => tab.entityId === sessionId)?.id,
      { workspace, sessionId }
    )
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  const showChat = async () =>
    page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
  await showChat()
  const chat = chatView(page)
  const propose = async () => {
    await chatComposer(chat).click()
    await page.keyboard.type('Run the prepared command')
    await chatSendButton(chat).click()
  }

  const card = chat.locator('[data-resource-view]')
  await propose()
  await expect(card).toContainText('Nothing is saved yet.', { timeout: 60_000 })
  await expect(card).toContainText('2.30')
  await expect(card).toContainText('0 / 1')
  await expect(card).toContainText(`quirky.pipelines · run-delivery · ${DEMO_RUN}`)
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
    await expect(page.locator('html')).toHaveClass(
      theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/
    )
    await capture(page, testInfo, `resource-view-preview-${theme}`)
  }
  await card.getByRole('button', { name: 'Decline' }).click()
  await expect(chat.getByText(`${title} closed`)).toBeVisible({ timeout: 30_000 })
  await expect(card).toHaveCount(0)
  expect(await savedForAgents()).toMatchObject({ ok: true, value: { views: [] } })

  await propose()
  await expect(card).toContainText('Nothing is saved yet.', { timeout: 60_000 })
  expect(await savedForAgents()).toMatchObject({ ok: true, value: { views: [] } })
  await card.getByRole('button', { name: 'Save view' }).click()
  await expect(card).toContainText('Saved view, version 1', { timeout: 30_000 })
  expect(await savedForAgents()).toMatchObject({ value: { views: [{ title, revision: 1 }] } })
  await saveToResources(page, testInfo)
  await pinToProjectHome(page)
  await showChat()
  await expect(card).toContainText('Saved view, version 1', { timeout: 30_000 })

  const web = await launchPairedWebClient(electronApp, await createRuntimeDesktopPairingOffer(page))
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  await setEveryDeviceProjects(electronApp, history, [DEMO_PROJECT])
  const place = { workspace }
  const listed = () => phone.call<ResourceViewEntries>('plugins.resourceViews.list', place)
  try {
    const [entry] = (await listed()).views
    const viewId = entry?.viewId ?? ''
    const onPhone = async () => {
      const answer = await phone.call<ResourceViewOpenAnswer>('plugins.resourceViews.open', {
        ...place,
        viewId,
        proposal: false
      })
      return answer.status === 'open'
        ? JSON.stringify(
            composeResourceView(answer, { locale: 'en', timeZone: 'UTC', words: WORDS })
          )
        : answer.reason
    }
    expect(await onPhone()).toContain('$2.30')

    await setSeen(web.page, 'visible')
    await waitForPairedClientWorktree(web.page, workspace)
    await web.page.evaluate((workspace) => {
      const state = window.__store?.getState()
      state?.setActiveView('terminal')
      state?.setActiveWorktree(workspace)
    }, workspace)
    const dialog = await openSavedViews(web.page)
    await dialog.getByRole('button', { name: title }).click()
    await expect(dialog).toContainText('$2.30', { timeout: 30_000 })
    await web.page.setViewportSize({ width: 420, height: 800 })
    expect(await dialog.evaluate((shown) => shown.scrollWidth <= shown.clientWidth)).toBe(true)
    await capture(web.page, testInfo, 'resource-view-saved-narrow-browser')

    await releaseWithout(page, provider, 'run-cost')
    await approvePlugin(page, pipelines)
    // Nobody reopens them: each open view asks again by itself.
    for (const shown of [card, dialog]) {
      await expect(shown).toContainText('Not permitted any more: cost.micros', { timeout: 60_000 })
      await expect(shown).toContainText('0 / 1')
      await expect(shown).not.toContainText('2.30')
    }
    expect(await onPhone()).toContain('0 / 1')
    expect(await onPhone()).not.toContain('2.30')
    await capture(web.page, testInfo, 'resource-view-cost-revoked')

    await dialog.getByRole('button', { name: 'Remove view' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Its runs, chat and plugins stay')
    await dialog.getByRole('button', { name: 'Remove view' }).click()
    await expect(dialog).toContainText('Removed. Its runs, chat and plugins are unchanged.')
    await expect(card).toContainText('This view isn’t available any more.', { timeout: 30_000 })
    expect(await onPhone()).toBe('missing')
    expect((await listed()).views).toEqual([])
    expect(await savedForAgents()).toMatchObject({ ok: true, value: { views: [] } })
    await expectRemovedInProjectHome(page)
    // What it read is still there, and an agent may still propose a view of it.
    await adjustRun(page, DEMO_PROJECT, { finished: true })
    const withoutCost = { ...definition, blocks: definition.blocks.slice(1) }
    const again = await runCompiledQuirkyCli(userDataDir, [
      ...call('resource_view_preview', { definition: withoutCost }),
      '--json'
    ])
    expect(again.json).toMatchObject({ ok: true, value: { status: 'previewed', inChat: false } })
    await capture(page, testInfo, 'resource-view-removed')
  } finally {
    phone.dispose()
    await web.dispose()
  }
})
