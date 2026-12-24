import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

test('Needs you waits for an explicit choice before sending a chat answer', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    (command) =>
      window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
    buildFakeAgentCommandOverride(claudeStub.command)
  )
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
  await chatComposer(chat).fill('Ask for my release preference')
  await chatComposer(chat).press('Enter')

  await expect(page.getByRole('button', { name: '1 needs you', exact: true })).toBeVisible({
    timeout: 30_000
  })
  await page.locator('[data-rail-tool="needs-you"]').click()
  const row = page
    .getByTestId('needs-you-panel')
    .locator('[data-needs-you-row]')
    .filter({ hasText: 'Which release channel?' })
  const title = row.getByRole('button', { name: 'Which release channel?', exact: true })
  await title.click()
  const send = row.getByRole('button', { name: 'Send answer', exact: true })
  const stable = row.getByRole('radio', { name: 'Stable', exact: true })
  const preview = row.getByRole('radio', { name: 'Preview', exact: true })
  await expect(send).toBeDisabled()
  await expect(stable).not.toBeChecked()
  await expect(preview).not.toBeChecked()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/needs-you-no-choice.png')
  })

  await preview.click()
  await expect(send).toBeEnabled()
  await expect(preview).toBeChecked()
  await row.getByRole('button', { name: 'Collapse', exact: true }).click()
  await title.click()
  await expect(send).toBeDisabled()
  await expect(stable).not.toBeChecked()
  await expect(preview).not.toBeChecked()

  await preview.click()
  await expect(stable).not.toBeChecked()
  await expect(preview).toBeChecked()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/needs-you-preview-selected.png')
  })
  await send.click()
  await expect(row.getByText('Sent “Preview”.', { exact: true })).toBeVisible()
  await expect(chat.getByText('Release preference answered.')).toBeVisible({ timeout: 30_000 })
})
