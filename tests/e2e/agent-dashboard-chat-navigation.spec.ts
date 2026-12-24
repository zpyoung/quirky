import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect } from './helpers/quirky-app'
import { createChatOnHost, test } from './helpers/structured-claude-stub'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'

const TITLE = 'Build a missing ShopScout spec piece'
const PROMPT = `Stop, I sent the wrong pick by mistake. Not Facebook Marketplace: don't contact Facebook at all. Build "Catch broken watch sources" (issue #6) instead.`
test('opens the agent chat from its board card instead of the builder terminal', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettingsOrThrow({
      defaultTuiAgent: 'claude',
      newChatEngine: { agent: 'claude' },
      agentCmdOverrides: { claude: command },
      experimentalAgentDashboardPopout: true,
      experimentalAgentDashboardMode: 'in-window',
      experimentalAgentDashboardShowIdle: true
    })
  }, buildFakeAgentCommandOverride(claudeStub.command))
  const sessionId = await createChatOnHost(page, worktreeId)
  await expect
    .poll(() =>
      page.evaluate(
        ({ worktreeId, sessionId }) =>
          window.__store
            ?.getState()
            .unifiedTabsByWorktree[worktreeId]?.some(
              (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
            ),
        { worktreeId, sessionId }
      )
    )
    .toBe(true)
  const tabId = await page.evaluate(
    ({ worktreeId, sessionId }) =>
      window.__store
        ?.getState()
        .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
    { worktreeId, sessionId }
  )
  if (!tabId) {
    throw new Error('The reviewer chat tab did not arrive')
  }
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabId}"]`).click()
  const chat = chatView(page)
  await chatComposer(chat).click()
  await page.keyboard.type(PROMPT)
  await chatSendButton(chat).click()
  await expect(chat.locator('[data-chat-row="user"]').filter({ hasText: PROMPT })).toBeVisible()
  await expect(chatSendButton(chat)).toBeVisible({ timeout: 30_000 })
  await page.evaluate(
    ({ worktreeId, tabId, title }) => {
      const store = window.__store
      const state = store?.getState()
      if (!store || !state) {
        throw new Error('Quirky store is unavailable')
      }
      store.setState({
        unifiedTabsByWorktree: {
          ...state.unifiedTabsByWorktree,
          [worktreeId]: state.unifiedTabsByWorktree[worktreeId].map((tab) =>
            tab.id === tabId ? { ...tab, customLabel: title } : tab
          )
        }
      })
      const terminal = state.tabsByWorktree[worktreeId]?.[0]
      if (!terminal) {
        throw new Error('The builder terminal is unavailable')
      }
      state.setActiveTabType('terminal', worktreeId)
      state.setActiveTab(terminal.id)
    },
    {
      worktreeId,
      tabId,
      title: TITLE
    }
  )

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(async (theme) => {
      await window.__store?.getState().updateSettingsOrThrow({ theme })
    }, theme)
    await page.getByRole('button', { name: /Agent Dashboard/ }).click()
    const board = page.locator('[data-agent-dashboard-sheet]')
    await expect(board).toBeVisible()
    await board.getByRole('button').filter({ hasText: PROMPT }).first().click()
    await expect(board).not.toBeVisible()
    await expect(page.getByText("No live terminal — this agent's pane has closed.")).toHaveCount(0)
    await expect
      .poll(() =>
        page.evaluate((worktreeId) => {
          const state = window.__store?.getState()
          const tab = state?.unifiedTabsByWorktree[worktreeId]?.find(
            (tab) => tab.contentType === 'agent-session'
          )
          const group = state?.groupsByWorktree[worktreeId]?.find(
            (group) => group.id === tab?.groupId
          )
          return group?.activeTabId
        }, worktreeId)
      )
      .toBe(tabId)
    await expect(chatComposer(chatView(page))).toBeVisible()
    await expect(
      chatView(page).locator('[data-chat-row="user"]').filter({ hasText: PROMPT })
    ).toBeVisible()
    const cdp = await page.context().newCDPSession(page)
    try {
      await cdp.send('Page.captureScreenshot', { format: 'png' })
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const name = `agent-board-open-chat-${theme}`
      const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
      await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
    } finally {
      await cdp.detach()
    }
  }
})
