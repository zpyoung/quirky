/**
 * A report from Pi-Bolt's `present` tool, end to end: turn its module on, ask for a report, and read
 * it in the built-in view, after a restart and in Pi-Bolt's own view. The extension is the real one,
 * packed; the program that loads it is a stand-in.
 */

import type { Locator, Page } from '@stablyai/playwright-test'
import {
  allowAgent,
  allowView,
  capture,
  closeSettings,
  expectReply,
  linkPlugin,
  openNewChat,
  openPluginSettings,
  packPlugin,
  readChatTab,
  send,
  startQuirky,
  visibleChat,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect, test } from './helpers/quirky-app'

const SUMMARY = 'The bundle grew by 38 KB, mostly from one new dependency.'

/** One summary as a reply, one report with its cells, and nothing said twice. */
async function expectOneReport(chat: Locator): Promise<void> {
  const report = chat.locator('[data-chat-row="visual"]')
  await expect(report).toHaveCount(1, { timeout: 30_000 })
  await expect(report).toContainText('Bundle size')
  await expect(report).toContainText('412 KB')
  await expect(report.getByRole('cell', { name: 'date-fns-tz' })).toBeVisible()
  await expect(report).not.toContainText(SUMMARY)
  await expect(chat.getByText(SUMMARY, { exact: true })).toHaveCount(1)
}

async function turnReportsOn(page: Page): Promise<void> {
  const row = page.locator('[data-approval="extension:pi-bolt"]')
  await row.getByRole('button', { name: 'Review Modules inside Pi-Bolt' }).click()
  const dialog = page.getByRole('dialog', { name: 'Turn on modules inside Pi-Bolt?' })
  await dialog.getByRole('checkbox', { name: /^Reports/ }).click()
  await dialog.getByRole('button', { name: 'Allow modules' }).click()
  await expect(dialog).toBeHidden()
  await expect(row).toContainText('Allowed')
}

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('a report shows once in the built-in view and in Pi-Bolt’s own', async ({}, testInfo) => {
  test.setTimeout(240_000)
  // The module only runs on a build with a committed report, and only Linux has one so far.
  const standIn = createPiBoltStandIn({ platform: 'linux-x64', chatView: true })
  let quirky: Quirky | undefined
  try {
    await packPlugin(standIn)
    quirky = await startQuirky(testInfo, standIn)
    let { page } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await turnReportsOn(page)
    await closeSettings(page)

    let chat = await openNewChat(page)
    await send(page, chat, 'show the report')
    await expectReply(chat, 'The report is above.')
    await expectOneReport(chat)
    await chat.getByText(SUMMARY, { exact: true }).scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'report-built-in-view')

    const { worktreeId } = quirky
    page = await quirky.restart()
    const restored = await readChatTab(page, worktreeId)
    await page.locator(`[data-testid="sortable-tab"][data-tab-id="${restored?.id}"]`).click()
    chat = visibleChat(page)
    await expectOneReport(chat)

    await openPluginSettings(page)
    await allowView(page)
    await closeSettings(page)
    const slot = page.locator('[data-chat-view-surface="tab"]:visible')
    await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })
    chat = visibleChat(page)
    await expectOneReport(chat)
    await chat.getByText(SUMMARY, { exact: true }).scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'report-pi-bolt-view')
  } finally {
    await quirky?.dispose()
    standIn.dispose()
  }
})
