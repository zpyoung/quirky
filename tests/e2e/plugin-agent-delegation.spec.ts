/**
 * Tasks a Pi-Bolt agent hands to specialists, end to end: allowing the module, a card with its state,
 * cost and Stop, a specialist's own tab, and what starting fresh does to one that still works. The
 * extension is the real one, packed; the program that loads it is a stand-in.
 */

import type { Locator } from '@stablyai/playwright-test'
import {
  allowAgent,
  captureThemes,
  closeSettings,
  expectReply,
  linkPlugin,
  modulesRow,
  openNewChat,
  packPlugin,
  readChatTab,
  reviewModules,
  send,
  startQuirky,
  visibleChat,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect, test } from './helpers/quirky-app'
import { createTurnChangesRepo } from './helpers/turn-changes-repo'

const FOUND = 'It stops after 3 attempts: src/reconnect.ts, line 1.'
const ANSWERS = 'Investigate: The retry limit'
const NEVER_ENDS = 'Investigate: The import queue'

const turnOf = (chat: Locator, words: string): Locator =>
  chat.locator('section[data-turn-key]').filter({ hasText: words })

const cardOf = (turn: Locator, specialist: string): Locator =>
  turn.getByRole('article', { name: `Reply from ${specialist}`, exact: true })

const button = (scope: Locator, name: string): Locator =>
  scope.getByRole('button', { name, exact: true })

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('a delegated task shows its state and cost, stops, and ends with a chat started fresh', async ({}, testInfo) => {
  test.setTimeout(300_000)
  // The module only runs on a build with a committed report, and only Linux has one so far.
  const standIn = createPiBoltStandIn({ platform: 'linux-x64', replyCostUsd: 0.04 })
  const repo = createTurnChangesRepo()
  let quirky: Quirky | undefined
  try {
    await packPlugin(standIn)
    quirky = await startQuirky(testInfo, standIn, undefined, repo.path)
    const { page, worktreeId } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)

    await test.step('a person allows it, knowing what it may do', async () => {
      const dialog = await reviewModules(page)
      const delegation = dialog.getByRole('checkbox', { name: /^Delegation/ })
      await expect(delegation).not.toBeChecked()
      await expect(dialog).toContainText(
        'Lets the agent hand bounded questions, reviews and edits to specialists'
      )
      await expect(dialog).toContainText(
        'It can make changes, so it never runs on a version Quirky hasn’t tested.'
      )
      await delegation.click()
      await captureThemes(page, testInfo, 'delegation-approval', delegation)
      await button(dialog, 'Allow modules').click()
      await expect(dialog).toBeHidden()
      await expect(modulesRow(page)).toContainText('Allowed')
      await closeSettings(page)
    })

    const chat = await openNewChat(page)
    await send(page, chat, 'Please hand out two checks')
    const first = turnOf(chat, 'Please hand out two checks')
    const working = cardOf(first, NEVER_ENDS)

    await test.step('one card has its answer and cost while the other still works', async () => {
      const answered = cardOf(first, ANSWERS)
      await expect(answered).toContainText(FOUND, { timeout: 60_000 })
      await expect(answered).toContainText('$0.08')
      await expect(button(working, 'Stop')).toBeVisible()
      await expect(button(working, 'Watch')).toBeVisible()
      await captureThemes(page, testInfo, 'delegation-card-working', working)
    })
    const lead = await readChatTab(page, worktreeId)
    const leadTab = page.locator(`[data-testid="sortable-tab"][data-tab-id="${lead?.id}"]`)

    await test.step('a specialist’s own tab takes no message and no fresh start', async () => {
      await button(working, 'Watch').click()
      const footer = page.locator('[data-peer-session-footer]:visible')
      await expect(footer).toContainText('a specialist works here on one task of the main chat', {
        timeout: 30_000
      })
      await expect(visibleChat(page).locator('[data-composer-toolbar]')).toHaveCount(0)
      await expect(button(visibleChat(page), 'Start fresh')).toHaveCount(0)
      await captureThemes(page, testInfo, 'delegation-specialist-tab', footer)
      await leadTab.click()
      await expect(working).toBeVisible()
    })

    await test.step('Stop ends one task and the agent goes on with what it has', async () => {
      await button(working, 'Stop').click()
      await expect(working).toContainText('Incomplete: you stopped it', { timeout: 30_000 })
      await expect(working).toContainText('$0.04')
      await expectReply(chat, 'Both checks are back.')
      await captureThemes(page, testInfo, 'delegation-card-stopped', working)
    })

    await test.step('starting fresh ends what still works and passes no answer on', async () => {
      await send(page, chat, 'Once more, hand out two checks')
      const second = turnOf(chat, 'Once more, hand out two checks')
      await expect(cardOf(second, ANSWERS)).toContainText(FOUND, { timeout: 60_000 })
      await expect(button(cardOf(second, NEVER_ENDS), 'Stop')).toBeVisible()
      await button(chat, 'Start fresh').click()
      const dialog = page.getByRole('dialog', { name: 'Start this request fresh?', exact: true })
      await expect(dialog).toContainText(
        'Work is still going on in this chat. Starting fresh stops all of it.'
      )
      await expect(dialog).toContainText('Answers of specialists: 3')
      await expect(dialog).not.toContainText(FOUND)
      await captureThemes(page, testInfo, 'delegation-fresh-start', dialog)
      await button(dialog, 'Start fresh').click()
      await expect(dialog).toBeHidden({ timeout: 60_000 })

      const fresh = visibleChat(page).filter({ has: page.locator('[data-chat-row="fork"]') })
      await expectReply(fresh, 'Took the request up again.')
      await expect(fresh.locator('[data-chat-row="peer-card"]')).toHaveCount(0)
      expect(standIn.prompts().at(-1)).toContain('Once more, hand out two checks')
      expect(standIn.prompts().at(-1)).not.toContain(FOUND)

      await leadTab.click()
      const goesOn = chat.locator('[data-chat-row="started-fresh"]')
      await expect(goesOn).toBeVisible()
      await expect(chat.locator('[data-peer-state="running"]')).toHaveCount(0)
      await captureThemes(page, testInfo, 'delegation-replaced-chat', goesOn)
    })
  } finally {
    await quirky?.dispose()
    repo.dispose()
    standIn.dispose()
  }
})
