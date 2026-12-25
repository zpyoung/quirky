import { decodePairingOffer, encodePairingOffer } from '../../src/shared/pairing'
import {
  answerRows,
  askForDecision,
  composerText,
  expectDecisionTurnDone,
  letStubPublishDecisions,
  reviseDecision,
  showChatTab
} from './helpers/decision-card-chat'
import { startFreezableTcpProxy, type FreezableTcpProxy } from './helpers/freezable-tcp-proxy'
import { waitForPairedClientWorktree } from './helpers/paired-client-host-session'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { capture } from './helpers/plugin-agent-chat-steps'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

test('a paired desktop cut off mid-answer learns its card was revised, and both desktops show the one answer', async ({
  quirkyPage: host,
  claudeStub
}, testInfo) => {
  test.setTimeout(420_000)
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

  const offer = decodePairingOffer((await createRuntimeDesktopPairingOffer(host)).pairingUrl)
  if (!('endpoint' in offer)) {
    throw new Error('expected a direct pairing offer')
  }
  const endpoint = new URL(offer.endpoint)
  let link: FreezableTcpProxy | null = null
  let client: PairedElectronClient | null = null
  try {
    link = await startFreezableTcpProxy(endpoint.hostname, Number(endpoint.port))
    endpoint.port = String(link.port)
    client = await launchPairedElectronClient(
      { pairingUrl: encodePairingOffer({ ...offer, endpoint: endpoint.toString() }) },
      testInfo,
      'decision-card'
    )
    const { page } = client
    await waitForPairedClientWorktree(page, worktreeId)
    await page.evaluate((id) => {
      window.__store?.getState().setActiveView('terminal')
      window.__store?.getState().setActiveWorktree(id)
    }, worktreeId)
    const chat = await showChatTab(page, worktreeId, sessionId)
    const card = chat.locator('[data-view-card]')
    const ship = card.getByRole('button', { name: 'Ship now' })
    await expect(ship).toBeEnabled({ timeout: 60_000 })
    await composerText(chat).click()
    await page.keyboard.type('Keep this draft')

    link.cut('silent')
    await reviseDecision(claudeStub)
    await expect(hostCard.getByRole('heading', { name: 'Latest plan' })).toBeVisible()
    await expectDecisionTurnDone(hostChat)
    await expect(card.getByRole('heading', { name: 'First plan' })).toBeVisible()
    await ship.focus()
    await page.keyboard.press('Enter')
    const tryAgain = card.getByRole('button', { name: 'Try again' })
    await expect(tryAgain).toBeVisible({ timeout: 120_000 })
    await expect(card.getByRole('status')).toContainText("Trying again can't send it twice.")
    await capture(page, testInfo, 'decision-card-unconfirmed')

    link.restore()
    // The connection returns in its own time, and until then each try stays unconfirmed.
    await expect(async () => {
      if (await tryAgain.isVisible()) {
        await tryAgain.click({ timeout: 2_000 })
      }
      await expect(card.getByRole('status')).toContainText(
        "This card changed before your answer arrived, so it wasn't sent. Check it",
        { timeout: 5_000 }
      )
    }).toPass({ timeout: 180_000 })
    await expect(card.getByRole('heading', { name: 'Latest plan' })).toBeVisible()
    await ship.focus()
    await page.keyboard.press('Enter')
    await expect(ship).toBeFocused()
    await expect(answerRows(hostChat)).toHaveCount(0)
    await expect(hostCard.getByRole('button')).toHaveText(['Ship now', 'Wait a day'])
    await capture(page, testInfo, 'decision-card-refused-stale')

    await card.getByRole('button', { name: 'Continue' }).focus()
    await page.keyboard.press('Enter')
    await expect(ship).toBeFocused()
    await page.keyboard.press('Enter')
    for (const [shownCard, shownChat] of [
      [card, chat],
      [hostCard, hostChat]
    ] as const) {
      await expect(shownCard.getByRole('status')).toContainText('Answered: Ship now', {
        timeout: 30_000
      })
      await expect(shownCard.getByRole('button')).toHaveCount(0)
      await expect(answerRows(shownChat)).toHaveCount(1)
    }
    await expect(composerText(chat)).toHaveText('Keep this draft')
    await capture(host, testInfo, 'decision-card-answered-elsewhere')
  } finally {
    await client?.dispose()
    await link?.close()
  }
})
