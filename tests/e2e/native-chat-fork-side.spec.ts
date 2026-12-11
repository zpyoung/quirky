import type { Locator, Page } from '@stablyai/playwright-test'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatStopButton } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

async function openSource(page: Page, command: string) {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    (override) =>
      window.__store?.getState().updateSettings({
        defaultTuiAgent: 'claude',
        agentCmdOverrides: { claude: override }
      }),
    buildFakeAgentCommandOverride(command)
  )
  const sessionId = await createChatOnHost(page, worktreeId)
  const findTab = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(findTab, { timeout: 30_000 }).toBeTruthy()
  const sourceTab = page.locator(`[data-testid="sortable-tab"][data-tab-id="${await findTab()}"]`)
  await sourceTab.click()
  return sourceTab
}

const visibleChats = (page: Page) => page.locator('[data-native-chat-root="true"]:visible')
const composerStop = (chat: Locator) => chatStopButton(chat.locator('[data-composer-toolbar]'))

async function send(page: Page, text: string): Promise<void> {
  const composer = chatComposer(visibleChats(page))
  await composer.click()
  await page.keyboard.insertText(text)
  await composer.press('Enter')
}

test.describe('forks and side chats', () => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')

  test('forks at a chosen reply and skips an in-flight reply for /fork', async ({
    quirkyPage: page,
    claudeStub
  }) => {
    const sourceTab = await openSource(page, claudeStub.command)
    const chat = visibleChats(page)
    const forkActions = chat.getByRole('button', { name: 'Fork from this response' })
    await send(page, 'First prompt')
    await expect(forkActions).toHaveCount(1, { timeout: 30_000 })
    await send(page, 'Second prompt')
    await expect(forkActions).toHaveCount(2)
    await forkActions.first().click()
    await expect(chat.locator('[data-chat-row="fork"]')).toBeVisible()
    await expect(chat.getByText('First prompt', { exact: true })).toBeVisible()
    await expect(chat.getByText('Second prompt', { exact: true })).toHaveCount(0)
    await expect(chat.locator('[data-turn-key]')).toHaveCount(1)

    await sourceTab.click()
    await send(page, 'slow third prompt')
    await expect(composerStop(chat)).toBeVisible()
    await send(page, '/fork')
    await expect(chat.locator('[data-chat-row="fork"]')).toBeVisible()
    await expect(chat.getByText('Second prompt', { exact: true })).toBeVisible()
    await expect(chat.getByText('slow third prompt', { exact: true })).toHaveCount(0)
    await sourceTab.click()
    await expect(composerStop(chat)).toBeVisible()
    await composerStop(chat).click()
  })

  test('places a /btw question beside a source that is still replying', async ({
    quirkyPage: page,
    claudeStub
  }) => {
    await openSource(page, claudeStub.command)
    const chats = visibleChats(page)
    await send(page, 'Context to share')
    await expect(chats.getByRole('button', { name: 'Fork from this response' })).toBeEnabled({
      timeout: 30_000
    })
    await send(page, 'slow source reply')
    await expect(composerStop(chats)).toBeVisible()
    await send(page, '/btw Explain just this detail')
    await expect(chats).toHaveCount(2)
    const side = chats.filter({ has: page.locator('[data-chat-row="fork"]') })
    const source = chats.filter({ hasText: 'slow source reply' })
    await expect(side.getByText('Explain just this detail', { exact: true })).toBeVisible()
    await expect(side.getByText('Context to share', { exact: true })).toBeVisible()
    await expect(side.getByText('slow source reply', { exact: true })).toHaveCount(0)
    await expect(source.getByText('Explain just this detail', { exact: true })).toHaveCount(0)
    await expect(composerStop(source)).toBeVisible()
    await composerStop(source).click()
  })
})
