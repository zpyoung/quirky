import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

test('restores the transcript and workspace files after a rewind and window reload', async ({
  quirkyPage: page,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const workspacePath = await page.evaluate((id) => {
    const worktrees = window.__store?.getState().worktreesByRepo ?? {}
    return Object.values(worktrees)
      .flat()
      .find((worktree) => worktree.id === id)?.path
  }, worktreeId)
  if (!workspacePath) {
    throw new Error('The rewind fixture has no worktree on disk')
  }
  const file = join(workspacePath, 'rewind-undo.txt')
  await writeFile(file, 'before the turn')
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
  const tab = page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`)
  await tab.click()
  const chat = chatView(page)
  await chatComposer(chat).click()
  await page.keyboard.type('A turn to restore')
  await chatSendButton(chat).click()
  const reply = chat.getByText('Stub reply.', { exact: true })
  await expect(reply).toBeVisible({ timeout: 30_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
  await writeFile(file, 'after the turn')
  const userRow = chat.locator('[data-chat-row="user"]')
  const prompt = userRow.getByText('A turn to restore', { exact: true })
  await prompt.hover()
  await userRow.getByRole('button', { name: 'Rewind to here', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Also rewind workspace files' })).toBeChecked()
  await page.getByRole('button', { name: 'Rewind', exact: true }).click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)
  await expect.poll(() => readFile(file, 'utf8')).toBe('before the turn')

  await page.reload()
  await waitForSessionReady(page)
  await tab.click()
  const undo = chat.getByRole('button', { name: 'Undo chat rewind' })
  await undo.click({ timeout: 30_000 })
  await expect(prompt).toBeVisible({ timeout: 30_000 })
  await expect(reply).toBeVisible()
  await expect.poll(() => readFile(file, 'utf8')).toBe('after the turn')
  await expect(undo).toHaveCount(0)

  await chat.getByRole('button', { name: 'Redo chat rewind', exact: true }).click()
  await page.getByRole('button', { name: 'Redo chat and file rewind', exact: true }).click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)
  await expect.poll(() => readFile(file, 'utf8')).toBe('before the turn')
  await expect(undo).toBeVisible()
})
