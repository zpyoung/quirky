import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

test('replies to a finished response without replacing the typed draft', async ({
  quirkyPage: page,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: command }
    })
  }, buildFakeAgentCommandOverride(claudeStub.command))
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
  const send = chatSendButton(chat)
  await composer.click()
  await page.keyboard.type('Start a reply test')
  await send.click()
  const reply = chat.getByText('Stub reply.')
  await expect(reply).toBeVisible({ timeout: 30_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
  await composer.click()
  await page.keyboard.type('What did you mean?')
  const source = reply.locator('xpath=ancestor::*[@data-chat-reply-item][1]')
  await source.hover()
  await source.getByRole('button', { name: 'Reply to message' }).click()
  await expect(chat.getByText('Replying to Claude', { exact: true })).toBeVisible()
  await expect(composer).toBeFocused()
  await send.click()
  await expect(chat.getByText('Replied to: Stub reply.')).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByText('What did you mean?', { exact: true })).toBeVisible()
})
