import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

test('shows a review opened by the agent as a card in its turn', async ({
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
  await page.keyboard.type('Report the opened review card')
  await chatSendButton(chat).click()
  const card = chat.locator('[data-chat-review="opened"]')
  await expect(card.getByText('Merge request !42 opened')).toBeVisible({ timeout: 30_000 })
  await expect(card.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
  await expect(card.locator('xpath=ancestor::section[@data-turn-key]')).toContainText(
    'Report the opened review card'
  )
})
