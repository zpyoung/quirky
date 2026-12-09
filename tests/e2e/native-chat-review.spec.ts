import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

test('shows review and question cards while keeping the next draft', async ({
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

  const composer = chat.locator('.cm-content[role="textbox"]')
  await expect(chatStopButton(chat)).toHaveCount(0)
  await composer.click()
  await page.keyboard.type('Ask for my release preference')
  await chatSendButton(chat).click()
  const question = chat.locator('[data-chat-prompt-band]')
  await expect(question.getByText('Which release channel?')).toBeVisible({ timeout: 30_000 })
  await composer.click()
  await page.keyboard.type('Keep this draft')
  await question.getByRole('button', { name: /Stable/ }).click()
  await question.getByRole('button', { name: 'Submit', exact: true }).click()
  await expect(chat.getByText('Release preference answered.')).toBeVisible({ timeout: 30_000 })
  await expect(composer).toHaveText('Keep this draft')
})
