// Clicking Send or Stop leaves focus in the composer, as Enter does, after the button disables.

import type { Locator, Page } from '@stablyai/playwright-test'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

function focusIsIn(composer: Locator): Promise<boolean> {
  return composer.evaluate((element) => element.contains(element.ownerDocument.activeElement))
}

async function openChat(page: Page, claudeCommand: string) {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: command }
    })
  }, buildFakeAgentCommandOverride(claudeCommand))
  const sessionId = await createChatOnHost(page, worktreeId)
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
  const chat = chatView(page)
  const composer = chatComposer(chat)
  await composer.click()
  return {
    chat,
    composer,
    send: chatSendButton(chat),
    stop: chatStopButton(chat),
    reply: chat.getByText('Stub reply.')
  }
}

test.describe('a click on the native chat composer button keeps focus in the composer', () => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')

  test('when Send disables at the end of the turn', async ({ quirkyPage: page, claudeStub }) => {
    const { composer, send, stop, reply } = await openChat(page, claudeStub.command)
    await page.keyboard.type('hello')
    await send.click()
    await expect(reply).toBeVisible({ timeout: 30_000 })
    await expect(stop).toHaveCount(0)
    await expect.poll(() => focusIsIn(composer)).toBe(true)
  })

  test('replies to a finished response without replacing the typed draft', async ({
    quirkyPage: page,
    claudeStub
  }) => {
    const { chat, composer, send, stop, reply } = await openChat(page, claudeStub.command)
    await page.keyboard.type('Start a reply test')
    await send.click()
    await expect(reply).toBeVisible({ timeout: 30_000 })
    await expect(stop).toHaveCount(0)
    await page.keyboard.type('What did you mean?')
    const source = reply.locator('xpath=ancestor::*[@data-chat-reply-item][1]')
    await source.hover()
    await source.getByRole('button', { name: 'Reply to message' }).click()
    await expect(chat.getByText('Replying to Claude', { exact: true })).toBeVisible()
    await expect.poll(() => focusIsIn(composer)).toBe(true)
    await send.click()
    await expect(chat.getByText('Replied to: Stub reply.')).toBeVisible({ timeout: 30_000 })
    await expect(chat.getByText('What did you mean?', { exact: true })).toBeVisible()
  })

  test('when Stop disables while the stop is in flight', async ({
    quirkyPage: page,
    claudeStub
  }) => {
    const { composer, send, stop } = await openChat(page, claudeStub.command)
    // The stub runs a prompt containing "slow" until it is interrupted.
    await page.keyboard.type('slow')
    await send.click()
    await stop.click()
    await expect(stop).toHaveCount(0, { timeout: 30_000 })
    await expect.poll(() => focusIsIn(composer)).toBe(true)
  })
})
