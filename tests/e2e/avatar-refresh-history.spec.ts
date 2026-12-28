import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { waitForSessionReady } from './helpers/store'
import { captureAvatarWorkspace, openAvatarWorkspace, test } from './helpers/avatar-workspace'

const QUESTION = 'Has Pi-Bolt started on the ShopScout plan?'
const ANSWER =
  'I have started Pi-Bolt now. Runewright is waiting for your go-ahead. I could not answer its agent because its terminal has no message route.'
const OTHER_REPLY = 'I will keep watching the open jobs.'

for (const { scenario, refreshReply } of [
  { scenario: 'repeat-answer', refreshReply: 'Pi-Bolt is working. Runewright is waiting.' },
  {
    scenario: 'terminal-question',
    refreshReply:
      'Nothing is waiting on you in the ask list. On this Mac, both Codex reviews are still running: pando list --merged: PR #43. "My decision" line: PR #41. Your Roundtable gets updated after it merges.\n\nI still haven\'t asked the Claude your week-goal question. If you haven\'t already, paste this into its terminal in wrk2-19-week-goal-service: "When a new week starts, what happens to last week\'s goal, and did you leave anything unfinished? Two lines."'
  }
]) {
  test(`avatar refresh keeps the conversation and its reply: ${scenario}`, async ({
    quirkyPage: page,
    claudeStub
  }, testInfo) => {
    await writeFile(
      path.join(path.dirname(claudeStub.launchLog), 'avatar-refresh.json'),
      JSON.stringify({
        question: QUESTION,
        answer: ANSWER,
        refreshReply,
        otherReply: OTHER_REPLY
      })
    )
    const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
    await writeFile(
      claudeStub.command,
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(process.cwd(), 'tests/e2e/fixtures/avatar-refresh-claude-stub.cjs'))} ${quote(claudeStub.launchLog)} "$@"\n`
    )
    await waitForSessionReady(page)
    await page.evaluate(async (command) => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('Quirky store is unavailable')
      }
      await state.updateSettingsOrThrow({
        agentCmdOverrides: { claude: command },
        tabAutoGenerateTitle: false,
        avatar: { enabled: false, engine: { agent: 'claude', model: null }, fallback: null }
      })
      const enabled = await window.api.runtime.call({
        method: 'avatar.setEnabled',
        params: { enabled: true }
      })
      if (!enabled.ok) {
        throw new Error(JSON.stringify(enabled))
      }
    }, buildFakeAgentCommandOverride(claudeStub.command))
    await openAvatarWorkspace(page)

    const pane = page.getByTestId('avatar-pane')
    const composer = pane.getByRole('textbox', { name: 'Message', exact: true })
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(composer).toBeEnabled({ timeout: 60_000 })
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.getByText('Ready to watch your jobs.', { exact: true })).toBeVisible({
      timeout: 30_000
    })
    await composer.fill('Keep watching the open jobs today')
    await composer.press('Enter')
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.getByText(OTHER_REPLY, { exact: true })).toBeVisible({ timeout: 30_000 })
    await composer.fill(QUESTION)
    await composer.press('Enter')
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.locator('[data-chat-row="avatar-refreshed"]')).toHaveCount(1, {
      timeout: 60_000
    })
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect
      .poll(async () => {
        const turns = await readFile(`${claudeStub.launchLog}.avatar-turns`, 'utf8')
        return turns
          .split('\n')
          .filter((turn) => turn.includes('Your earlier context was cleared.')).length
      })
      .toBe(1)

    await composer.fill('Keep watching after the refresh')
    await composer.press('Enter')
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.getByText(OTHER_REPLY, { exact: true })).toHaveCount(2, { timeout: 30_000 })
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.getByText(QUESTION, { exact: true })).toHaveCount(1)
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.getByText(ANSWER, { exact: true })).toHaveCount(1)
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.getByText('Keep watching the open jobs today', { exact: true })).toHaveCount(
      1
    )
    const replyText = refreshReply.split('\n\n').at(-1) ?? refreshReply
    const reply = pane.getByText(replyText, { exact: true })
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(reply).toHaveCount(1)
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect
      .poll(() =>
        pane.evaluate((element, text) => {
          const divider = element.querySelector('[data-chat-row="avatar-refreshed"]')
          return Array.from(element.querySelectorAll('p')).some(
            (paragraph) =>
              paragraph.textContent === text &&
              divider !== null &&
              Boolean(divider.compareDocumentPosition(paragraph) & Node.DOCUMENT_POSITION_FOLLOWING)
          )
        }, replyText)
      )
      .toBe(true)
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.getByText(/You are the user's avatar:/)).toHaveCount(0)
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.getByText(/No reply/)).toHaveCount(0)
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(pane.locator('[data-chat-row="user"]')).toHaveCount(3)

    // SAFETY: these are the two supported literal appearance settings.
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(
        (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
        theme
      )
      // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
      await pane.getByText(ANSWER, { exact: true }).scrollIntoViewIfNeeded()
      await captureAvatarWorkspace(page, testInfo, `avatar-refresh-history-${scenario}-${theme}`)
    }
  })
}
