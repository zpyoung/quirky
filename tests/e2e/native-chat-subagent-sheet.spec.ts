import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

test('opens a subagent reply in the chat pane and restores focus on Escape', async ({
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
  await chatComposer(chat).click()
  await page.keyboard.type('Delegate the release notes')
  await chatSendButton(chat).click()
  const trigger = chat
    .locator('li[data-agent-state]')
    .getByRole('button', { name: /Map release notes/ })
  await expect(trigger).toBeVisible({ timeout: 30_000 })
  await trigger.click()
  const sheet = chat.locator('[data-chat-subagent-sheet]')
  await expect(sheet.getByText('Subagent inspected the changelog.', { exact: true })).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Main agent', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(trigger).toBeFocused()
})
