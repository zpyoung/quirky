import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

for (const outcome of ['acknowledge', 'stop'] as const) {
  test(`steering waits visibly for acknowledgement and can ${outcome}`, async ({
    quirkyPage: page,
    claudeStub
  }, testInfo) => {
    const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
    writeFileSync(
      claudeStub.command,
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.resolve('tests/e2e/fixtures/claude-delayed-acknowledgement.cjs'))} ${quote(claudeStub.launchLog)} "$@"\n`
    )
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
    const waiting = chat
      .getByRole('status')
      .filter({ hasText: 'Waiting for the agent to acknowledge this message.' })
    await composer.fill('Wait for checks')
    await chatSendButton(chat).click()
    const dir = path.dirname(claudeStub.launchLog)
    await expect
      .poll(() => existsSync(path.join(dir, 'first-received')), { timeout: 30_000 })
      .toBe(true)
    await expect(waiting).toHaveCount(0)
    await page.screenshot({
      path: testInfo.outputPath(`appearance-screenshots/idle-send-pending-${outcome}.png`)
    })
    writeFileSync(path.join(dir, 'acknowledge-first'), 'yes')
    const stop = chatStopButton(chat.locator('[data-composer-mode="chat"]'))
    await expect(stop).toBeVisible({ timeout: 30_000 })
    await expect(waiting).toHaveCount(0)
    await composer.fill('Stop, I sent the wrong pick. Answer my question first.')
    await composer.press('ControlOrMeta+Enter')
    await expect(waiting).toBeVisible({ timeout: 30_000 })
    await expect(waiting).toContainText(
      'It may wait for the current command to finish. Use Stop to interrupt.'
    )
    await expect(composer.locator('.cm-placeholder')).toBeVisible()
    await expect(chatSendButton(chat)).toBeDisabled()
    await expect(stop).toBeEnabled()
    await page.screenshot({
      path: testInfo.outputPath(`appearance-screenshots/steering-waiting-${outcome}.png`)
    })

    if (outcome === 'acknowledge') {
      writeFileSync(path.join(dir, 'finish-command'), 'yes')
      await expect(chat.getByText('I can read your correction now.', { exact: true })).toBeVisible({
        timeout: 30_000
      })
    } else {
      await stop.click()
      await expect
        .poll(() => existsSync(path.join(dir, 'interrupted')), { timeout: 30_000 })
        .toBe(true)
    }
    await expect(waiting).toHaveCount(0, { timeout: 30_000 })
  })
}
