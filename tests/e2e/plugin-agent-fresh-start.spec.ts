/**
 * Starting a stalled Pi-Bolt chat fresh, end to end: what the dialog shows, the refusal once a named
 * file changed, the new chat and the row that leads to it. The program is a stand-in.
 */

import type { Locator, Page } from '@stablyai/playwright-test'
import {
  allowAgent,
  capture,
  captureThemes,
  closeSettings,
  expectReply,
  linkPlugin,
  openNewChat,
  readChatTab,
  send,
  startQuirky,
  visibleChat,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect, test } from './helpers/quirky-app'
import { createTurnChangesRepo, numberedLines } from './helpers/turn-changes-repo'

/** One line that is too long to show whole at first, and names two files. */
const REQUEST =
  'Retries stop too early in `src/retry.ts`. Keep the limit, count only attempts that reached the server, and leave the wait between them as it is. When the server answers that it is busy, wait as long as it says. Keep every name that is exported now, and tell me which tests in `src/retry.test.ts` have to change and why.'
const NOTE = 'Leave the wait alone and check in again.'

const freshButton = (scope: Locator): Locator =>
  scope.getByRole('button', { name: 'Start fresh', exact: true })

const dialogOf = (page: Page, name: string): Locator =>
  page.getByRole('dialog', { name, exact: true })

const items = (dialog: Locator, kind: string): Locator =>
  dialog.locator(`[data-fresh-start-item="${kind}"]`)

const successorOf = (page: Page): Locator =>
  visibleChat(page).filter({ has: page.locator('[data-chat-row="fork"]') })

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('a stalled chat’s request goes on in a new chat that is given only what was shown', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const standIn = createPiBoltStandIn()
  const repo = createTurnChangesRepo()
  let quirky: Quirky | undefined
  try {
    quirky = await startQuirky(testInfo, standIn, undefined, repo.path)
    const { page, worktreeId } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await closeSettings(page)
    const chat = await openNewChat(page)
    await send(page, chat, REQUEST)
    await expectReply(chat, 'Stand-in reply to: Retries stop too early')
    const parent = await readChatTab(page, worktreeId)

    await test.step('the dialog shows the whole request and gives the focus back', async () => {
      await freshButton(chat).click()
      const dialog = dialogOf(page, 'Start this request fresh?')
      const request = items(dialog, 'request')
      await expect(request).toContainText('Your request')
      await expect(items(dialog, 'file')).toHaveCount(2)
      await expect(items(dialog, 'file').filter({ hasText: 'src/retry.ts' })).toHaveCount(1)
      await expect(dialog).toContainText('Agent messages: 1')
      await captureThemes(page, testInfo, 'fresh-start-dialog', dialog)
      await request.getByRole('button', { name: 'Show more' }).click()
      const less = request.getByRole('button', { name: 'Show less' })
      await expect(less).toHaveAttribute('aria-expanded', 'true')
      await captureThemes(page, testInfo, 'fresh-start-dialog-open-item', dialog)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()
      await expect(freshButton(chat)).toBeFocused()
    })

    await test.step('nothing starts once a named file is not what was shown', async () => {
      await freshButton(chat).click()
      const dialog = dialogOf(page, 'Start this request fresh?')
      await expect(items(dialog, 'file')).toHaveCount(2)
      repo.write('src/retry.ts', numberedLines('retry', 5))
      await freshButton(dialog).click()
      const refused = dialogOf(page, 'No new chat yet')
      await expect(refused).toContainText(
        'The chat or a file you named changed since this was shown. Check it again.'
      )
      expect(standIn.prompts()).toHaveLength(1)
      await captureThemes(page, testInfo, 'fresh-start-changed', refused)
      await refused.getByRole('button', { name: 'Check again' }).click()
      await expect(items(dialog, 'file')).toHaveCount(2)
    })

    await test.step('the new chat takes the request over and names where it came from', async () => {
      const dialog = dialogOf(page, 'Start this request fresh?')
      await dialog.getByLabel('Note for the new agent (optional)').fill(NOTE)
      await freshButton(dialog).click()
      await expect(dialog).toBeHidden({ timeout: 30_000 })
      const fresh = successorOf(page)
      const from = fresh.locator('[data-chat-row="fork"]')
      await expect(from).toContainText(/^Started fresh from /, { timeout: 30_000 })
      await expectReply(fresh, 'Checked in: again')
      const prompt = standIn.prompts().at(-1)
      expect(prompt).toContain('count only attempts that reached the server')
      expect(prompt).toContain(NOTE)
      expect(prompt).not.toContain('Stand-in reply to')
      expect(repo.read('src/retry.ts')).toBe(numberedLines('retry', 5))
      await captureThemes(page, testInfo, 'fresh-start-new-chat', from)
    })

    await test.step('the earlier chat leads to it and starts no second one', async () => {
      await page.locator(`[data-testid="sortable-tab"][data-tab-id="${parent?.id}"]`).click()
      const goesOn = visibleChat(page).locator('[data-chat-row="started-fresh"]')
      await expect(goesOn).toContainText('This request goes on in a new chat, started fresh.')
      await captureThemes(page, testInfo, 'fresh-start-earlier-chat', goesOn)
      await goesOn.getByRole('button', { name: 'Open', exact: true }).click()
      await expect(successorOf(page)).toBeVisible()

      await page.locator(`[data-testid="sortable-tab"][data-tab-id="${parent?.id}"]`).click()
      await expect(goesOn).toBeVisible()
      await page.setViewportSize({ width: 640, height: 900 })
      await expect(freshButton(visibleChat(page))).toBeVisible()
      await capture(page, testInfo, 'fresh-start-header-narrow')
      await page.setViewportSize({ width: 1200, height: 900 })
      await freshButton(visibleChat(page)).click()
      const started = dialogOf(page, 'Already started fresh')
      await expect(started).toContainText('This request goes on in another chat.')
      await capture(page, testInfo, 'fresh-start-already')
      await started.getByRole('button', { name: 'Open that chat' }).click()
      await expect(successorOf(page)).toBeVisible()
      expect(standIn.prompts()).toHaveLength(2)
    })
  } finally {
    await quirky?.dispose()
    repo.dispose()
    standIn.dispose()
  }
})
