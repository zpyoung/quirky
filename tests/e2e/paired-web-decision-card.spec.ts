import {
  answerRows,
  askForDecision,
  composerText,
  expectDecisionTurnDone,
  letStubPublishDecisions,
  reviseDecision,
  showChatTab
} from './helpers/decision-card-chat'
import { waitForPairedClientWorktree } from './helpers/paired-client-host-session'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedWebClient
} from './helpers/paired-electron-client'
import { capture } from './helpers/plugin-agent-chat-steps'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

test('a paired browser draws the decision card itself, and one answer locks it there and on the desktop', async ({
  electronApp,
  quirkyPage: host,
  claudeStub
}, testInfo) => {
  test.setTimeout(300_000)
  await waitForSessionReady(host)
  const worktreeId = await waitForActiveWorktree(host)
  await letStubPublishDecisions(host, claudeStub)
  const sessionId = await createChatOnHost(host, worktreeId)
  const hostChat = await showChatTab(host, worktreeId, sessionId)
  await askForDecision(host, hostChat)
  const hostCard = hostChat.locator('[data-view-card]')
  await expect(hostCard.getByRole('heading', { name: 'First plan' })).toBeVisible({
    timeout: 60_000
  })

  const web = await launchPairedWebClient(electronApp, await createRuntimeDesktopPairingOffer(host))
  try {
    const { page } = web
    await waitForPairedClientWorktree(page, worktreeId)
    await page.evaluate((id) => {
      window.__store?.getState().setActiveView('terminal')
      window.__store?.getState().setActiveWorktree(id)
    }, worktreeId)
    const chat = await showChatTab(page, worktreeId, sessionId)
    const card = chat.locator('[data-view-card]')
    await expect(card.getByRole('button', { name: 'Ship now' })).toBeEnabled({ timeout: 60_000 })
    await composerText(chat).click()
    await page.keyboard.type('Keep this draft')

    await reviseDecision(claudeStub)
    await expectDecisionTurnDone(hostChat)
    for (const shown of [card, hostCard]) {
      await expect(shown.getByRole('heading', { name: 'Latest plan' })).toBeVisible({
        timeout: 30_000
      })
      await expect(shown.getByText('All checks passed.')).toBeVisible()
      await expect(shown.getByRole('button')).toHaveText(['Ship now', 'Wait a day'])
    }
    await capture(page, testInfo, 'decision-card-paired-browser')

    // Held first, so a card the other side has already answered leaves nothing to wait for.
    const presses = await Promise.all([
      card.getByRole('button', { name: 'Wait a day' }).elementHandle(),
      hostCard.getByRole('button', { name: 'Ship now' }).elementHandle()
    ])
    await Promise.all(
      presses.map((button) =>
        button?.evaluate((element) => {
          element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        })
      )
    )

    const chosen = hostCard.locator('[data-chosen]')
    await expect(chosen).toHaveText(/^(Ship now|Wait a day)$/, { timeout: 30_000 })
    const answer = (await chosen.textContent()) ?? ''
    for (const [shownCard, shownChat] of [
      [card, chat],
      [hostCard, hostChat]
    ] as const) {
      await expect(shownCard.getByRole('status')).toContainText(`Answered: ${answer}`, {
        timeout: 30_000
      })
      await expect(shownCard.getByRole('button')).toHaveCount(0)
      await expect(answerRows(shownChat)).toHaveCount(1)
    }
    await expect(composerText(chat)).toHaveText('Keep this draft')
    await capture(page, testInfo, 'decision-card-paired-browser-answered')
  } finally {
    await web.dispose()
  }
})
