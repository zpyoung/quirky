import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

test('a quota cut offers manual Continue and opens the owning host’s Accounts without sending the draft', async ({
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
  const continueButton = chat.getByRole('button', { name: 'Continue', exact: true })
  await expect(continueButton).toHaveCount(0)
  await composer.fill('Trigger the Claude quota limit')
  await chatSendButton(chat).click()
  await expect(continueButton).toBeEnabled({ timeout: 30_000 })
  await composer.fill('Keep this draft')
  await chat.getByRole('button', { name: 'Open Accounts' }).click()
  await expect(page.locator('#accounts-claude')).toBeVisible()
  await page.getByRole('button', { name: 'Close settings' }).click()
  await expect(composer).toHaveText('Keep this draft')
  await expect(chat.getByText('Continue where you left off.', { exact: true })).toHaveCount(0)
  await continueButton.click()
  await expect(chat.getByText('Continue where you left off.', { exact: true })).toHaveCount(1)
  await expect(chat.getByText('Stub reply.', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(composer).toHaveText('Keep this draft')
  await expect(continueButton).toHaveCount(0)
})
