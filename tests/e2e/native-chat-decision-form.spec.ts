import type { ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import {
  answerRows,
  askForDecision,
  composerText,
  expectDecisionTurnDone,
  letStubPublishDecisions,
  RELEASE_FORM,
  reviseDecision,
  showChatTab,
  tabTo
} from './helpers/decision-card-chat'
import { capture, expectReply } from './helpers/plugin-agent-chat-steps'
import { expect } from './helpers/quirky-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

const LAYOUTS = [
  { name: 'wide', width: 1440 },
  { name: 'narrow', width: 760 }
]

/** The open form in both themes, wide and narrow, with nothing cut off at its side. */
async function captureLayouts(
  page: Page,
  panel: Locator,
  capturedAs: (name: string) => Promise<void>
) {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (value) => window.__store?.getState().updateSettingsOrThrow({ theme: value }),
      theme
    )
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    for (const { name, width } of LAYOUTS) {
      await page.setViewportSize({ width, height: 900 })
      const card = panel.locator('[data-view-card]')
      await expect(card).toBeVisible()
      await expect
        .poll(() => card.evaluate((element) => element.scrollWidth <= element.clientWidth))
        .toBe(true)
      await capturedAs(`decision-form-${name}-${theme}`)
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

test('a form in the panel is filled in, corrected and submitted once by keyboard, across a revision and a restart', async ({
  claudeStub,
  launchEnv,
  testRepoPath
}, testInfo) => {
  test.setTimeout(300_000)
  const session = createRestartSession(testInfo, { PATH: launchEnv.PATH ?? '' })
  let app: ElectronApplication | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    await page.setViewportSize({ width: 1440, height: 900 })
    const worktreeId = await attachRepoAndOpenTerminal(page, testRepoPath)
    await waitForSessionReady(page)
    await letStubPublishDecisions(page, claudeStub, RELEASE_FORM)
    const sessionId = await createChatOnHost(page, worktreeId)
    const chat = await showChatTab(page, worktreeId, sessionId)
    await askForDecision(page, chat)

    const chip = chat.getByRole('button', { name: /^First plan v1.*Needs an answer/ })
    await expect(chip).toBeVisible({ timeout: 60_000 })
    await composerText(chat).click()
    await page.keyboard.type('Keep this draft')
    await chip.focus()
    await page.keyboard.press('Enter')
    const panel = page.getByRole('region', { name: 'Visuals' })
    const stable = panel.getByRole('radio', { name: 'Stable' })
    const beta = panel.getByRole('radio', { name: 'Beta' })
    const days = panel.getByRole('textbox', { name: 'Days to bake?' })
    const submit = panel.getByRole('button', { name: 'Use this plan' })
    const outgoing = panel.getByRole('region', { name: 'Your answer' })

    // From here to the answer, only the keyboard.
    await panel.getByRole('button', { name: 'Close visuals' }).focus()
    await tabTo(page, stable)
    await page.keyboard.press('ArrowDown')
    await expect(beta).toBeChecked()
    await tabTo(page, days)
    await page.keyboard.type('40')
    await tabTo(page, submit)
    await page.keyboard.press('Enter')
    await expect(days).toBeFocused()
    await expect(days).toHaveAccessibleDescription('Enter a whole number from 0 to 30.')
    await captureLayouts(page, panel, (name) => capture(page, testInfo, name))
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('3')
    await expect(days).toHaveAccessibleDescription('')
    await expect(outgoing.getByRole('definition')).toHaveText(['Beta', '3'])

    await tabTo(page, submit)
    await reviseDecision(claudeStub)
    await expect(panel.getByRole('heading', { name: 'Latest plan' })).toBeVisible()
    await expect(panel.getByRole('status')).toContainText('This card changed since you started.')
    await page.keyboard.press('Enter')
    await expect(submit).toBeFocused()
    await expectDecisionTurnDone(chat)
    await expect(answerRows(chat)).toHaveCount(0)
    await capture(page, testInfo, 'decision-form-revised')

    await tabTo(page, panel.getByRole('button', { name: 'Continue with my answers' }))
    await page.keyboard.press('Enter')
    await expect(outgoing.getByRole('definition')).toHaveText(['Beta', '3'])
    await tabTo(page, submit)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')

    await expect(panel.locator('[data-view-answer="answered"]')).toBeFocused()
    await expect(panel.getByRole('definition')).toHaveText(['Beta', '3'])
    await expect(answerRows(chat)).toHaveCount(1)
    await expect(answerRows(chat)).toContainText('My answer to "Latest plan": Use this plan')
    await expect(composerText(chat)).toHaveText('Keep this draft')
    await capture(page, testInfo, 'decision-form-answered')
    // A quit in the middle of a turn opens the offer to resume it over the restored chat.
    await expectReply(chat, 'Stub reply.')

    await session.close(app)
    app = undefined
    const relaunched = await session.launch()
    app = relaunched.app
    const restarted = relaunched.page
    await waitForSessionReady(restarted)
    await restarted.evaluate((id) => window.__store?.getState().setActiveWorktree(id), worktreeId)
    const history = await showChatTab(restarted, worktreeId, sessionId)
    await history.getByRole('button', { name: /^Latest plan .*Answered/ }).click()
    const past = restarted.getByRole('region', { name: 'Visuals' }).locator('[data-view-card]')
    await expect(past.getByRole('definition')).toHaveText(['Beta', '3'])
    await expect(past.getByRole('status')).toContainText('Answered')
    await expect(past.locator('[data-view-control]')).toHaveCount(0)
    await expect(answerRows(history)).toHaveCount(1)
    await capture(restarted, testInfo, 'decision-form-after-restart')
  } finally {
    await session.dispose(app)
  }
})
