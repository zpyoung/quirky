import { expect } from './helpers/quirky-app'
import { closeRightDock, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

test('keeps Plan mode after the chat is reopened and can return to Build', async ({
  quirkyPage: page,
  claudeStub
}) => {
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
  const tab = page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`)
  await tab.click()
  const plan = chatView(page).getByRole('button', { name: 'Plan mode', exact: true })
  await expect(plan).toHaveAttribute('aria-pressed', 'false')
  await plan.click()
  await expect(plan).toHaveAttribute('aria-pressed', 'true')

  await page.reload()
  await waitForSessionReady(page)
  await tab.click()
  await expect(plan).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
  await plan.click()
  await expect(plan).toHaveAttribute('aria-pressed', 'false')
})

// Separate tests so a failure at one width still yields the other's measurement and screenshot.
for (const size of [
  { name: 'wide', width: 1600, height: 900, minTranscript: 400 },
  { name: 'narrow', width: 1000, height: 800, minTranscript: 240 }
]) {
  test(`keeps the transcript usable beside a long waiting plan, ${size.name}`, async ({
    quirkyPage: page,
    claudeStub
  }, testInfo) => {
    await waitForSessionReady(page)
    // The default Avatar dock would leave the narrow chat about 350 px wide.
    await closeRightDock(page)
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
    await chatComposer(chat).fill('Propose a long plan')
    await chatComposer(chat).press('Enter')
    await chat.getByRole('button', { name: 'Review plan', exact: true }).click({ timeout: 30_000 })
    const panel = chat.getByRole('region', { name: 'Plan', exact: true })
    await expect(panel).toBeVisible()

    const view = chat.locator('[data-chat-view]')
    const transcript = chat.locator('[data-native-chat-scroll]')
    await page.setViewportSize({ width: size.width, height: size.height })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size.width)
    await page.screenshot({
      path: testInfo.outputPath(`appearance-screenshots/plan-panel-${size.name}.png`)
    })
    await expect(async () => {
      const [viewBox, transcriptBox, panelBox] = await Promise.all([
        view.boundingBox(),
        transcript.boundingBox(),
        panel.boundingBox()
      ])
      if (!viewBox || !transcriptBox || !panelBox) {
        throw new Error('the transcript or the plan panel is not rendered')
      }
      expect(transcriptBox.width).toBeGreaterThanOrEqual(size.minTranscript)
      expect(transcriptBox.x + transcriptBox.width).toBeLessThanOrEqual(panelBox.x + 0.5)
      expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(viewBox.x + viewBox.width + 0.5)
      expect(viewBox.x + viewBox.width).toBeLessThanOrEqual(size.width + 0.5)
    }).toPass({ timeout: 10_000 })
    await panel.getByRole('button', { name: 'Close plan', exact: true }).click()
    await expect(panel).toBeHidden()
  })
}
