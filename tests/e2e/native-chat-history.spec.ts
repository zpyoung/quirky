import type { Locator, Page } from '@stablyai/playwright-test'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../src/renderer/src/components/native-chat/native-chat-pagination'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, SUPPORTED, test } from './helpers/structured-claude-stub'

async function openTab(page: Page, worktreeId: string, sessionId: string): Promise<void> {
  const findTab = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find(({ entityId }) => entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(findTab, { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await findTab()}"]`).click()
}

async function newChat(
  page: Page,
  command: string
): Promise<{ worktreeId: string; sessionId: string }> {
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
  await openTab(page, worktreeId, sessionId)
  return { worktreeId, sessionId }
}

async function sendPrompt(chat: Locator, prompt: string): Promise<void> {
  const composer = chatComposer(chat)
  await composer.fill(prompt)
  await composer.press('Enter')
}

test.describe('Native Chat transcript', () => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper requires a POSIX shell')

  test('loading older journal entries preserves the line the reader was looking at', async ({
    quirkyPage: page,
    claudeStub
  }) => {
    const { worktreeId, sessionId } = await newChat(page, claudeStub.command)
    const chat = chatView(page)
    const scroller = chat.locator('[data-native-chat-scroll]')
    await sendPrompt(chat, `Fixture history rows: ${NATIVE_CHAT_INITIAL_LIMIT + 20}`)
    await expect(chat.getByText('Fixture history tail.', { exact: true })).toBeVisible({
      timeout: 30_000
    })

    await page.reload()
    await waitForSessionReady(page)
    await openTab(page, worktreeId, sessionId)
    const older = chat.getByRole('button', { name: 'Load older messages', exact: true })
    await older.scrollIntoViewIfNeeded()
    await expect(chat.getByText('Fixture history line 1.', { exact: true })).toHaveCount(0)
    const anchor = await scroller.evaluate((element) => {
      const viewport = element.getBoundingClientRect()
      for (const reply of element.querySelectorAll('[data-chat-reply-item]')) {
        const { top, bottom } = reply.getBoundingClientRect()
        const id = reply.getAttribute('data-chat-reply-item')
        if (id && top >= viewport.top && bottom <= viewport.bottom && bottom > top) {
          return { id, offset: top - viewport.top }
        }
      }
      throw new Error('No reply line is visible in the current journal page.')
    })

    await older.click()
    await expect(chat.getByText('Fixture history line 1.', { exact: true })).toHaveCount(1)
    await expect
      .poll(() =>
        scroller
          .evaluate((element, anchorId) => {
            const reply = [...element.querySelectorAll('[data-chat-reply-item]')].find(
              (entry) => entry.getAttribute('data-chat-reply-item') === anchorId
            )
            return reply
              ? reply.getBoundingClientRect().top - element.getBoundingClientRect().top
              : Infinity
          }, anchor.id)
          .then((offset) => Math.abs(offset - anchor.offset))
      )
      .toBeLessThan(10)
  })

  test('places out-of-order tool results under the calls that produced them', async ({
    quirkyPage: page,
    claudeStub
  }) => {
    await newChat(page, claudeStub.command)
    const chat = chatView(page)
    await sendPrompt(chat, 'Render paired fixture tools')
    await expect(chat.getByText('Stub reply.', { exact: true })).toBeVisible({ timeout: 30_000 })
    const activity = chat.locator('details[aria-label="Tool activity"]')
    if ((await activity.getAttribute('open')) === null) {
      await activity.locator(':scope > summary').click()
    }
    await expect(activity.locator('li')).toHaveText([/Bash echo alpha/, /Bash echo beta/])
    const alpha = activity.locator('li').filter({ hasText: 'Bash echo alpha' })
    const beta = activity.locator('li').filter({ hasText: 'Bash echo beta' })
    await expect(alpha).toHaveAttribute('data-call-state', 'completed')
    await expect(beta).toHaveAttribute('data-call-state', 'failed')
    await alpha.locator('summary').click()
    await beta.locator('summary').click()
    await expect(alpha.locator('pre')).toContainText('Alpha fixture completed.')
    await expect(beta.locator('pre')).toContainText('Beta fixture failed.')
    await expect(alpha.locator('pre')).not.toContainText('Beta fixture failed.')
    await expect(beta.locator('pre')).not.toContainText('Alpha fixture completed.')
  })
})
