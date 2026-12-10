import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'

// Why this spec exists: the floating panel once rendered the shared group tree in a block
// container, so every group body — and every pane anchored to one — measured 0px tall while
// the whole unit suite stayed green (jsdom computes no layout). Only a real renderer can
// assert that a pane owns actual pixels, so the pin lives here.

// Why: mirrors FLOATING_TERMINAL_WORKTREE_ID in src/shared/constants.ts.
// E2E specs avoid importing renderer/shared modules into the Playwright runner.
const FLOATING_WORKTREE_ID = 'global-floating-terminal'
const PANEL_SELECTOR = '[data-floating-terminal-panel]'
const OPEN_PANEL_SELECTOR = `${PANEL_SELECTOR}[aria-hidden="false"]`
const GROUP_BODY_SELECTOR = '[data-tab-group-body-id]'
const GROUP_STRIP_SELECTOR = '[data-tab-group-strip-id]'
// The default panel is 560px tall with a 36px titlebar; anything near zero is the regression.
const MIN_PANE_EDGE_PX = 100

type E2EUnifiedTab = {
  id: string
  contentType: string
  groupId: string
}

type E2EStoreState = {
  settings: Record<string, unknown>
  unifiedTabsByWorktree: Record<string, E2EUnifiedTab[] | undefined>
  createUnifiedTab: (
    worktreeId: string,
    contentType: 'simulator',
    init: { label: string; recordInteraction: false }
  ) => E2EUnifiedTab
  activateTab: (tabId: string) => void
  dropUnifiedTab: (
    tabId: string,
    target: { groupId: string; splitDirection?: 'left' | 'right' | 'up' | 'down' }
  ) => boolean
}

type E2EStore = {
  getState: () => E2EStoreState
  setState: (partial: Partial<E2EStoreState>) => void
}

type E2EWindow = typeof window & {
  __store?: E2EStore
}

async function seedFloatingSimulatorTabs(page: Page): Promise<E2EUnifiedTab[]> {
  const tabs = await page.evaluate((worktreeId) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `__store` is the dev/e2e store handle Quirky injects on window; the cast only names it.
    const store = (window as E2EWindow).__store
    if (!store) {
      throw new Error('Store unavailable')
    }
    const state = store.getState()
    store.setState({
      settings: {
        ...state.settings,
        floatingTerminalEnabled: true,
        mobileEmulatorEnabled: true
      }
    })
    const refreshed = store.getState()
    const existing = (refreshed.unifiedTabsByWorktree[worktreeId] ?? []).filter(
      (tab) => tab.contentType === 'simulator'
    )
    while (existing.length < 2) {
      existing.push(
        refreshed.createUnifiedTab(worktreeId, 'simulator', {
          label: `Mobile Emulator ${existing.length + 1}`,
          recordInteraction: false
        })
      )
    }
    refreshed.activateTab(existing[0].id)
    return existing.map((tab) => ({
      id: tab.id,
      contentType: tab.contentType,
      groupId: tab.groupId
    }))
  }, FLOATING_WORKTREE_ID)
  await page.waitForFunction(
    (panelSelector) => Boolean(document.querySelector(panelSelector)),
    PANEL_SELECTOR,
    { timeout: 30_000 }
  )
  return tabs
}

async function captureFloatingWorkspace(page: Page, testInfo: TestInfo): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('floating-workspace-screenshots', 'split-workspace.png')
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach('floating-workspace-split', {
      path: screenshot,
      contentType: 'image/png'
    })
  } finally {
    await cdp.detach()
  }
}

test('floating splits retain both tab strips and their own creation targets', async ({
  quirkyPage
}, testInfo) => {
  await quirkyPage.setViewportSize({ width: 1280, height: 900 })
  const [first, second] = await seedFloatingSimulatorTabs(quirkyPage)
  const rightDock = quirkyPage.locator('[data-dock-slot="right-top"]')
  if ((await rightDock.count()) === 0) {
    await quirkyPage.locator('[data-rail-tool="avatar"]').click()
  }
  await expect(rightDock).toBeVisible()
  const trigger = quirkyPage.locator('button[data-floating-terminal-toggle]')
  if ((await quirkyPage.locator(OPEN_PANEL_SELECTOR).count()) > 0) {
    await trigger.click()
  }
  await trigger.click()
  await expect(quirkyPage.locator(OPEN_PANEL_SELECTOR)).toBeVisible()

  const openPanel = quirkyPage.locator(OPEN_PANEL_SELECTOR).first()
  const soleBody = openPanel.locator(GROUP_BODY_SELECTOR)
  await expect(soleBody).toHaveCount(1)
  const soleBox = await soleBody.boundingBox()
  expect(soleBox, 'single group body must have a box').not.toBeNull()
  expect(soleBox!.height, 'single group body height').toBeGreaterThan(MIN_PANE_EDGE_PX)
  expect(soleBox!.width, 'single group body width').toBeGreaterThan(MIN_PANE_EDGE_PX)

  // The emulator pane overlay anchors to the group body; it must cover the same rect,
  // not sit at 0px like the regression this spec pins.
  const paneBox = await openPanel.locator('[data-emulator-pane]:visible').first().boundingBox()
  expect(paneBox, 'anchored pane must have a box').not.toBeNull()
  expect(paneBox!.height).toBeGreaterThan(MIN_PANE_EDGE_PX)

  // Move Tab to Split → Right (the context-menu path dispatches this same store action).
  const moved = await quirkyPage.evaluate(
    ({ tabId, groupId }) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `__store` is the dev/e2e store handle Quirky injects on window; the cast only names it.
      const store = (window as E2EWindow).__store
      if (!store) {
        throw new Error('Store unavailable')
      }
      return store.getState().dropUnifiedTab(tabId, { groupId, splitDirection: 'right' })
    },
    { tabId: second.id, groupId: second.groupId }
  )
  expect(moved, 'split move must be accepted by the store').toBe(true)

  const splitBodies = openPanel.locator(GROUP_BODY_SELECTOR)
  await expect(splitBodies).toHaveCount(2)
  for (const body of await splitBodies.all()) {
    const box = await body.boundingBox()
    expect(box, 'each split group body must have a box').not.toBeNull()
    expect(box!.height, 'split group body height').toBeGreaterThan(MIN_PANE_EDGE_PX)
    expect(box!.width, 'split group body width').toBeGreaterThan(MIN_PANE_EDGE_PX)
  }

  const strips = openPanel.locator(GROUP_STRIP_SELECTOR)
  await expect(strips).toHaveCount(2)
  const leftStrip = openPanel.locator(`[data-tab-group-strip-id="${first.groupId}"]`)
  const rightStrip = strips.filter({ has: quirkyPage.locator(`[data-tab-id="${second.id}"]`) })
  await expect(leftStrip.locator(`[data-tab-id="${first.id}"]`)).toBeVisible()
  await expect(rightStrip.locator(`[data-tab-id="${second.id}"]`)).toBeVisible()
  const activeWorkspace = await quirkyPage.evaluate(
    () => window.__store?.getState().activeWorktreeId
  )

  await leftStrip.getByRole('button', { name: 'New tab', exact: true }).click()
  await quirkyPage.getByRole('menuitem', { name: /^New Terminal/ }).click()
  const terminal = leftStrip.locator('[data-tab-id]').filter({ hasText: 'Terminal' })
  await expect(terminal).toBeVisible()
  await rightStrip.getByRole('button', { name: 'New tab', exact: true }).click()
  await quirkyPage.getByRole('menuitem', { name: /^New Browser Tab/ }).click()
  await expect(
    rightStrip.locator('[data-tab-id]').filter({ hasText: 'New Browser Tab' })
  ).toBeVisible()
  await expect(terminal).toBeVisible()
  expect(await quirkyPage.evaluate(() => window.__store?.getState().activeWorktreeId)).toBe(
    activeWorkspace
  )
  await captureFloatingWorkspace(quirkyPage, testInfo)
})
