import { randomUUID } from 'node:crypto'
import type { ElectronApplication, FrameLocator, Page } from '@stablyai/playwright-test'
import { mobilePluginPanelFrameSchema } from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import { openMobilePanelView } from './mobile-panel-view'
import { waitForPairedClientWorktree } from './paired-client-host-session'
import type { PairedMobileClient } from './paired-mobile-client'
import { expect } from './quirky-app'

export const PIPELINES = 'quirky.pipelines'

export function pipelinesPanel(page: Page): FrameLocator {
  return page.frameLocator('iframe[title="Pipelines"]')
}

/** Opens the host's panel from a paired desktop or browser, as a person does. */
export async function openHostPipelines(page: Page): Promise<FrameLocator> {
  const worktreeId = await waitForPairedClientWorktree(page)
  await page.evaluate((id) => {
    const state = window.__store?.getState()
    const worktree = state?.allWorktrees().find((entry) => entry.id === id)
    state?.setActiveView('terminal')
    state?.setActiveWorktree(id, worktree?.hostId)
  }, worktreeId)
  await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Host plugin: Pipelines' }).click({ timeout: 30_000 })
  return pipelinesPanel(page)
}

export async function openPhonePipelines(
  app: ElectronApplication,
  phone: PairedMobileClient
): Promise<Page> {
  const socket = await phone.openSocket()
  const request = async (method: string, params: unknown) => {
    const id = randomUUID()
    socket.send(id, method, params)
    const frame = () => socket.frames.find((entry) => entry.id === id)
    await expect
      .poll(frame, { timeout: 30_000, intervals: [10, 30, 100] })
      .toMatchObject({ ok: true })
    return frame()?.result
  }
  const handle = randomUUID()
  const ready = mobilePluginPanelFrameSchema.parse(
    await request('plugins.mobile.panelOpen', {
      handle,
      pluginKey: PIPELINES,
      panelId: 'pipelines'
    })
  )
  if (ready.type !== 'ready') {
    throw new Error('The Pipelines panel did not open on the phone')
  }
  return openMobilePanelView(app, request, handle, ready, 'Pipelines')
}

const runRow = (panel: FrameLocator) => panel.getByRole('button', { name: /^Feature · running/ })

async function shownAround(panel: FrameLocator): Promise<string> {
  const page = panel.owner().page()
  const shown = await Promise.all(
    page.frames().map((frame) =>
      frame
        .locator('body')
        .innerText({ timeout: 2000 })
        .catch(() => 'nothing readable')
    )
  )
  return shown.join('\n---\n').slice(0, 4000)
}

/** Reads the run again, as pressing it in Run History does, until it says what is expected. */
export async function expectRunSays(panel: FrameLocator, text: string | RegExp): Promise<void> {
  const says = expect(async () => {
    await panel
      .getByRole('tab', { name: 'Run History' })
      .dispatchEvent('click', {}, { timeout: 5000 })
    await runRow(panel).dispatchEvent('click', {}, { timeout: 5000 })
    await expect(panel.locator('main')).toContainText(text, { timeout: 5000 })
  }).toPass({ timeout: 90_000 })
  // Playwright takes no screenshot of the browser's window when a test fails.
  await says.catch(async (error) => {
    throw new Error(`Expected ${text}, but the page says:\n${await shownAround(panel)}`, {
      cause: error
    })
  })
}

/** The panel may have noticed by itself, which takes the run out of its list. */
export async function expectRunClosed(panel: FrameLocator, reason: string): Promise<void> {
  await expect(async () => {
    if ((await runRow(panel).count()) > 0) {
      await runRow(panel).dispatchEvent('click', {}, { timeout: 1000 })
    }
    await expect(panel.getByText(reason)).toBeVisible({ timeout: 5000 })
  }).toPass({ timeout: 45_000 })
}
