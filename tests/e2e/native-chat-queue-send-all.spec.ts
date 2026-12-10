import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../src/shared/structured-agent-session-send-mutation'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

test('Send all delivers the stopped queue in order as one message', async ({
  quirkyPage: page,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: command },
      nativeChatQueueFollowUps: true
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
  await composer.click()
  await page.keyboard.type('slow')
  await chatSendButton(chat).click()
  const stop = chatStopButton(chat.locator('[data-composer-mode="chat"]'))
  await expect(stop).toBeVisible()
  const queue = chat.getByRole('list', { name: 'Queued messages' })
  // Submit a phone-style pick through the real host while Claude still owes the active turn.
  const status = await page.evaluate(
    (id) =>
      window.api.runtime.call({
        method: 'agentSession.history',
        params: { sessionId: id, direction: 'tail' }
      }),
    sessionId
  )
  const history = z
    .object({
      ok: z.literal(true),
      result: z.object({ ok: z.literal(true), page: z.object({ fence: z.number() }) })
    })
    .parse(status)
  const picked = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: history.result.page.fence,
    queuedAgent: 'codex',
    options: { model: 'gpt-6', effort: 'high' },
    body: structuredAgentSessionSendBody('picked from another client', [])
  })
  expect(
    await page.evaluate(
      (params) => window.api.runtime.call({ method: 'agentSession.send', params }),
      picked
    )
  ).toMatchObject({ ok: true })
  const pickedRow = queue
    .locator('[data-queued-message-id]')
    .filter({ hasText: 'picked from another client' })
  await expect(pickedRow).toContainText('Codex · gpt-6 · high')
  await expect(pickedRow.getByRole('button', { name: 'Send now' })).toBeVisible()
  await pickedRow.getByRole('button', { name: 'Delete queued message' }).click()
  await expect(pickedRow).toHaveCount(0)
  for (const text of ['first prompt', 'second prompt']) {
    await composer.click()
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
    await expect(queue.getByText(text, { exact: true })).toBeVisible()
  }
  await stop.click()
  const sendAll = chat.getByRole('button', { name: 'Send all', exact: true })
  await expect(sendAll).toBeEnabled({ timeout: 30_000 })
  await sendAll.click()
  await expect(queue).toHaveCount(0, { timeout: 30_000 })
  const sent = chat.locator('[data-chat-row="user"]').filter({ hasText: 'Queued #1' })
  await expect(sent).toHaveCount(1, { timeout: 30_000 })
  await expect(sent).toHaveText(/Queued #1\s+first prompt[\s\S]*Queued #2\s+second prompt/)
})
