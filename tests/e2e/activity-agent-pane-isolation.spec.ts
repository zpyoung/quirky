import { randomUUID } from 'node:crypto'
import type { Page } from '@stablyai/playwright-test'
import { makePaneKey } from '../../src/shared/stable-pane-id'
import { emitCodexHookStatus, readHookEndpoint } from './helpers/agent-hook-endpoint'
import { test, expect } from './helpers/quirky-app'
import { getActiveTabId, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForPaneIdentitySnapshot } from './helpers/terminal'

function terminalPane(page: Page, leafId: string) {
  return page.locator(`.pane[data-leaf-id="${leafId}"]`)
}

function terminalTab(page: Page, tabId: string) {
  return page.getByTestId('sortable-tab').and(page.locator(`[data-tab-id="${tabId}"]`))
}

function activePane(page: Page) {
  return page.evaluate(() => {
    const state = window.__store?.getState()
    const worktreeId = state?.activeWorktreeId
    const tabId = state?.activeTabId
    return {
      worktreeId,
      groupId: worktreeId ? state?.activeGroupIdByWorktree[worktreeId] : undefined,
      tabId,
      type: state?.activeTabType,
      leafId: tabId ? window.__paneManagers?.get(tabId)?.getActivePane()?.leafId : undefined
    }
  })
}

async function showInlineAgents(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Display', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Show properties/ }).press('ArrowRight')
  const activity = page.getByRole('menuitemcheckbox', { name: 'Agent activity', exact: true })
  await expect(activity).toBeVisible()
  if ((await activity.getAttribute('aria-checked')) !== 'true') {
    await activity.click()
  }
  const full = page.getByRole('menuitemradio', { name: 'Full list', exact: true })
  await full.click()
  await expect(full).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
}

const LEFT = 'Synthetic task in the left pane'
const RIGHT = 'Synthetic task in the right pane'
const SPLIT_GROUP = 'Synthetic task in the other tab group'

test.describe('Sidebar agent pane isolation', () => {
  test.afterEach(async ({ quirkyPage, electronApp }) => {
    const window = await electronApp.browserWindow(quirkyPage)
    expect(await window.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
      false,
      false
    ])
  })

  for (const surface of ['Activity sidebar', 'workspace card'] as const) {
    test(`${surface} reveals the exact terminal pane behind each row`, async ({
      quirkyPage: page,
      electronApp
    }) => {
      await waitForSessionReady(page)
      const worktreeId = await waitForActiveWorktree(page)
      await page.getByRole('button', { name: 'Split Terminal Right', exact: true }).click()
      const {
        tabId,
        panes: [left, right]
      } = await waitForPaneIdentitySnapshot(page, 2)
      if (!left || !right) {
        throw new Error('Expected two live terminal leaves')
      }
      const endpoint = await readHookEndpoint(electronApp)
      const publish = async (tabId: string, leafId: string, prompt: string, done = false) => {
        const origin = { paneKey: makePaneKey(tabId, leafId), worktreeId, sessionId: randomUUID() }
        await emitCodexHookStatus(endpoint, { ...origin, state: 'working', prompt })
        if (done) {
          await emitCodexHookStatus(endpoint, {
            ...origin,
            state: 'done',
            lastAssistantMessage: 'Finished the synthetic task.'
          })
        }
      }
      await publish(tabId, left.leafId, LEFT)
      await publish(tabId, right.leafId, RIGHT, true)
      const expectPane = async (targetTabId: string, leafId: string, groupId?: string) => {
        await expect
          .poll(() => activePane(page))
          .toMatchObject({
            worktreeId,
            tabId: targetTabId,
            leafId,
            type: 'terminal',
            ...(groupId === undefined ? {} : { groupId })
          })
        await expect(terminalPane(page, leafId)).toBeVisible()
      }

      if (surface === 'Activity sidebar') {
        await page.getByRole('button', { name: 'View activity', exact: true }).click()
        const row = (prompt: string) =>
          page.getByRole('button').filter({
            has: page.getByText(prompt, { exact: true })
          })
        await row(LEFT).click()
        await expectPane(tabId, left.leafId)
        await expect(
          page.getByRole('button', { name: 'Turn off activity view', exact: true })
        ).toHaveAttribute('aria-pressed', 'true')
        await row(RIGHT).click()
        await expectPane(tabId, right.leafId)
        return
      }

      await showInlineAgents(page)
      const worktree = page
        .getByRole('region', { name: 'Worktrees', exact: true })
        .getByRole('option')
        .and(page.locator(`[data-worktree-id="${worktreeId}"]`))
      const agents = worktree.getByRole('group', { name: 'Agents', exact: true })
      const row = (prompt: string) => agents.getByTitle(prompt, { exact: true })
      await page.locator('[data-rail-tool="files"]').click()
      await page
        .locator('[data-file-explorer-row]')
        .filter({
          has: page.getByText('README.md', { exact: true })
        })
        .click()
      await expect(page.locator('.rich-markdown-editor')).toBeVisible()
      await expect(terminalPane(page, left.leafId)).toBeHidden()
      await row(LEFT).click()
      await expectPane(tabId, left.leafId)
      const { groupId } = await activePane(page)
      expect(groupId).toBeTruthy()
      await row(RIGHT).click()
      await expectPane(tabId, right.leafId, groupId)

      await page.getByRole('button', { name: 'New tab', exact: true }).click()
      await page.getByRole('menuitem', { name: /^New Terminal\b/ }).click()
      await expect.poll(() => getActiveTabId(page)).not.toBe(tabId)
      const {
        tabId: secondTabId,
        panes: [other]
      } = await waitForPaneIdentitySnapshot(page, 1)
      if (!other) {
        throw new Error('Expected a live terminal in the second tab')
      }
      await terminalTab(page, secondTabId).click({ button: 'right' })
      await page
        .getByRole('menuitem', { name: 'Move Tab to Split', exact: true })
        .press('ArrowRight')
      const rightSplit = page.getByRole('menuitem', { name: 'Right', exact: true })
      await expect(rightSplit).toBeVisible()
      await expect(rightSplit).toBeFocused()
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await activePane(page)).groupId).not.toBe(groupId)
      const { groupId: secondGroupId } = await activePane(page)
      expect(secondGroupId).toBeTruthy()
      await publish(secondTabId, other.leafId, SPLIT_GROUP)

      await row(LEFT).click()
      await expectPane(tabId, left.leafId, groupId)
      await row(SPLIT_GROUP).click()
      await expectPane(secondTabId, other.leafId, secondGroupId)
      await row(RIGHT).click()
      await expectPane(tabId, right.leafId, groupId)
    })
  }
})
