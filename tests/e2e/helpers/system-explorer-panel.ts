import { randomUUID } from 'node:crypto'
import type { ElectronApplication, FrameLocator, Locator, Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import {
  SYSTEM_EXPLORER,
  type SystemExplorerPlace
} from '../../../src/shared/behavior-review/system-explorer'
import { mobilePluginPanelFrameSchema } from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import type { RuntimeCapability } from '../../../src/shared/protocol-version'
import { captureIssuePanel } from './issues-pilot'
import { openMobilePanelView } from './mobile-panel-view'
import type { RuntimeDesktopPairingOffer } from './paired-electron-client'
import { pairMobileClient } from './paired-mobile-client'
import { expect } from './quirky-app'

export const explorerFrame = (page: Page): FrameLocator =>
  page.frameLocator('iframe[title="System Explorer"]')

export const settled = (frame: FrameLocator) =>
  expect(frame.locator('main[aria-busy="true"], [role="treeitem"][aria-busy="true"]')).toHaveCount(
    0,
    { timeout: 30_000 }
  )

/** Native pointer coordinates in hidden Electron can miss a sandboxed frame. */
export async function press(frame: FrameLocator, name: string) {
  const button = frame.getByRole('button', { name, exact: true })
  await expect(button).toBeEnabled()
  await button.dispatchEvent('click')
}

/** A hidden window's frame can hold the keyboard while its document has no window focus. */
export const expectKeyboardOn = (target: Locator) =>
  expect.poll(() => target.evaluate((element) => element === document.activeElement)).toBe(true)

export const question = (frame: FrameLocator) => frame.locator('#question')
export const names = (frame: FrameLocator) => frame.locator('#tree .name')
export const item = (frame: FrameLocator, name: string) =>
  frame.locator('#tree').getByText(name, { exact: true }).locator('..')

export const failureView = (frame: FrameLocator) =>
  frame.getByRole('region', { name: 'What if a step fails' })

/** Sends a key to the item that has the keyboard, and never moves it there first. */
export async function key(frame: FrameLocator, name: string) {
  const current = frame.locator('#tree [tabindex="0"]')
  await expectKeyboardOn(current)
  await pressUntilHeard(frame, current, name)
  await settled(frame)
}

/** A hidden window can drop a key before its frame gets it. A key that the frame got is sent once. */
async function pressUntilHeard(frame: FrameLocator, target: Locator, name: string) {
  const root = frame.locator('html')
  await root.evaluate((element) => {
    delete element.dataset.heard
    const hear = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        element.dataset.heard = event.key
      }
    }
    element.addEventListener('keydown', hear, { capture: true, once: true })
  })
  await expect(async () => {
    if ((await root.getAttribute('data-heard')) === null) {
      await target.press(name)
    }
    await expect(root).toHaveAttribute('data-heard', name, { timeout: 1_000 })
  }).toPass({ timeout: 10_000 })
}

/** Goes down to the next item of this name, as a person with only a keyboard would. */
export async function goTo(frame: FrameLocator, name: string) {
  const selected = frame.locator('[role="treeitem"][aria-selected="true"] .name')
  for (let moves = 0; moves < 40 && (await selected.textContent()) !== name; moves += 1) {
    await key(frame, 'ArrowDown')
  }
  await expect(selected).toHaveText(name)
}

export async function search(frame: FrameLocator, text: string, words = text) {
  await question(frame).fill(text)
  await question(frame).press('Enter')
  await expect(frame.locator('#resolved')).toContainText(words)
  await settled(frame)
}

export async function build(frame: FrameLocator) {
  await press(frame, 'Build index')
  await expect(frame.getByRole('button', { name: 'Update index', exact: true })).toBeVisible({
    timeout: 120_000
  })
  await settled(frame)
}

/** The ID of the workspace whose files are explored. */
export async function chosenWorkspace(frame: FrameLocator): Promise<string> {
  const [workspaceId] = z
    .tuple([z.string()])
    .rest(z.unknown())
    .parse(JSON.parse(await frame.locator('#index').inputValue()))
  return workspaceId
}

/** Shows the saved files of a workspace, or its last commit. */
export async function chooseVersion(
  frame: FrameLocator,
  workspaceId: string,
  tree: 'working' | 'head'
) {
  await frame.locator('#index').selectOption(JSON.stringify([workspaceId, tree, null, null]))
  await settled(frame)
}

export const recordedPath = (frame: FrameLocator) =>
  frame.getByRole('region', { name: 'Recorded path' })

export async function capture(page: Page, frame: FrameLocator, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, name, frame)
  } finally {
    await cdp.detach()
  }
}

/** Brings the first tab of a kind to the front, as a click on it in the tab strip does. */
export async function showTab(page: Page, kind: 'plugin' | 'terminal' | 'diff') {
  await page.evaluate((contentType) => {
    const state = window.__store!.getState()
    const tab = Object.values(state.unifiedTabsByWorktree)
      .flat()
      .find((one) => one.contentType === contentType)
    if (!tab) {
      throw new Error(`There is no ${contentType} tab`)
    }
    state.activateTab(tab.id)
    state.setActiveTabType(contentType === 'diff' ? 'editor' : contentType, tab.worktreeId)
  }, kind)
}

export const returnToExplorer = (page: Page) => showTab(page, 'plugin')

export const expectNoSidewaysScroll = (frame: FrameLocator) =>
  expect
    .poll(() => frame.locator('html').evaluate((root) => root.scrollWidth <= root.clientWidth))
    .toBe(true)

/** What the list says, item by item, with the identity each one has. */
export const itemsOf = (frame: FrameLocator) =>
  frame.locator('#tree [role="treeitem"]').evaluateAll((nodes) =>
    nodes.map((node) => ({
      id: node.getAttribute('data-id'),
      text: node.textContent?.replaceAll(/\s+/g, ' ').trim()
    }))
  )

export type PhoneRequest = (method: string, params: unknown) => Promise<unknown>

/** A phone with one socket, as the app holds one. */
export async function openPhone(
  offer: RuntimeDesktopPairingOffer,
  capabilities?: readonly RuntimeCapability[]
) {
  const phone = pairMobileClient(offer, capabilities)
  const socket = await phone.openSocket()
  const request: PhoneRequest = async (method, params) => {
    const id = randomUUID()
    socket.send(id, method, params)
    const reply = () => socket.frames.find((one) => one.id === id)
    await expect
      .poll(reply, { timeout: 30_000, intervals: [10, 30, 100] })
      .toMatchObject({ ok: true })
    return reply()?.result
  }
  return { request, dispose: () => phone.dispose() }
}

/** The explorer in the phone's own document at 390 px, at a place if a review leads there. */
export async function openExplorerOnPhone(
  app: ElectronApplication,
  request: PhoneRequest,
  place?: SystemExplorerPlace
) {
  const handle = randomUUID()
  const { pluginKey, panelId } = SYSTEM_EXPLORER
  const ready = mobilePluginPanelFrameSchema.parse(
    await request('plugins.mobile.panelOpen', { handle, pluginKey, panelId })
  )
  if (ready.type !== 'ready') {
    throw new Error('System Explorer did not open on the phone')
  }
  const page = await openMobilePanelView(app, request, handle, ready, 'System Explorer', place)
  return { page, frame: explorerFrame(page) }
}
