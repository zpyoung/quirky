import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import {
  captureChatScreenshot,
  chatComposer,
  chatSendButton,
  chatTab,
  chatView
} from './helpers/native-chat-view'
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
  const container = chat.locator('[data-composer-mode]')
  const toolbar = container.locator('[data-composer-toolbar]')
  await chatComposer(container).click()
  await page.keyboard.type('Delegate the release notes')
  await chatSendButton(toolbar).click()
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

test('keeps five subagents on a card and the strip, and a subagent permission in the band', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: command },
      nativeChatAppearance: { workDetail: 'detailed' }
    })
  }, buildFakeAgentCommandOverride(claudeStub.command))
  const sessionId = await createChatOnHost(page, worktreeId)
  await (await chatTab(page, worktreeId, sessionId)).click()
  const chat = chatView(page)
  const container = chat.locator('[data-composer-mode]')
  const toolbar = container.locator('[data-composer-toolbar]')
  await chatComposer(container).click()
  await page.keyboard.type('Start the five builds')
  await chatSendButton(toolbar).click()

  // SC-12: T1 finished, T3 waits on the owner and the other three work on.
  const card = chat.locator('[data-task-card]')
  await expect(card.locator('li[data-task-state]')).toHaveCount(5, { timeout: 30_000 })
  await expect(card.locator('li[data-task-state="done"]')).toHaveCount(1)
  await expect(card.locator('li[data-task-state="needs-you"]')).toHaveCount(1)
  await expect(card.locator('li[data-task-state="working"]')).toHaveCount(3)
  await expect(card.locator('li[data-task-state="needs-you"]')).toContainText('Build T3')
  const strip = chat.locator('[data-native-chat-background-tasks]')
  await expect(
    strip.getByRole('button', { name: '4 tasks running, 1 needs you', exact: true })
  ).toBeVisible()
  // SC-13: the permission waits in the band above the composer, not in the stream.
  const band = chat.locator('[data-chat-prompt-band]')
  const allow = band.getByRole('button', { name: 'Allow', exact: true })
  await expect(allow).toBeVisible()
  await expect(chat.locator('section[data-turn-key] [data-chat-ask="approval"]')).toHaveCount(0)
  await captureChatScreenshot(page, testInfo, 'tasks-strip-and-band')

  await allow.click()
  await expect(band).toHaveCount(0)
  await expect(chat.getByText('All five builds finished.', { exact: true })).toBeVisible({
    timeout: 30_000
  })
  await expect(strip).toHaveCount(0)
  await expect(card.locator('li[data-task-state="done"]')).toHaveCount(5)

  // The answered permission becomes a step of the run that asked: T3's own, named for it, in the
  // card's turn below the card. The Agent calls draw only as the card's rows.
  const turn = chat.locator('section[data-turn-key]', { has: page.locator('[data-task-card]') })
  const t3Run = turn.locator('[data-work-run][data-run-producer="Build T3"]')
  await expect(t3Run).toHaveCount(1)
  await expect(t3Run.getByRole('button', { name: /^Build T3 · / })).toBeVisible()
  const receipt = t3Run.locator('[data-approval-decision="allowed"]')
  await expect(receipt).toContainText('Allowed')
  await expect(receipt).toContainText('pnpm vitest run src/main/native-chat/shared-skills')
  const cardBox = await card.boundingBox()
  const runBox = await t3Run.boundingBox()
  expect(runBox!.y).toBeGreaterThan(cardBox!.y)
  await expect(turn.locator('[data-work-run]', { hasText: 'other tool' })).toHaveCount(0)
  await captureChatScreenshot(page, testInfo, 'tasks-finished-receipt')
})
