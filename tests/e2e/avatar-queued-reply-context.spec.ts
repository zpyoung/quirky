import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../src/shared/structured-agent-session-send-mutation'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { waitForSessionReady } from './helpers/store'
import { captureAvatarWorkspace, openAvatarWorkspace, test } from './helpers/avatar-workspace'

const REQUEST =
  "Pando: let me pin a worktree, so clean and reap never remove it. If it's already there, just tell me. Have another agent check it before it's merged."
const OFFER =
  "Plain list doesn't show the lock; list --verbose does. Adding it to plain list would be a small change if you want it."
const YES = 'Yes, go ahead with that small change.'
const REPORTS = `Three answers are back.

Runewright range on hover: already there, so no work. Pointing at a tower site shows its range, and on a phone tapping it does, both while placing and during a wave. It came in with WRK-20. The Claude read the code but didn't run the game. If it seemed missing to you, an old copy could be why, or the small tap targets on a phone (a small fix).

ShopScout demo: 3 made-up vacuum offers. Nothing was created or changed.

| Offer | Price | Seller | Details |
| --- | --- | --- | --- |
| TidyCo Lite cordless | $119.00 | Sample Mart | New, free delivery |
| TidyCo Max cordless | $95.00 | eBay | Used, Sampletown pickup, seller rated 99% from 250 |
| TidyCo Max cordless | $189.00 + $8.99 delivery | Sample Outlet | New |

Pando reap help: you're right. It only says reap removes expired temporary worktrees "that are safe to remove". These are the drafted lines:

Keeps the main checkout and any worktree that is not ephemeral, not past its TTL,
locked, has uncommitted or untracked files, or contains another worktree.
By default also keeps detached HEADs and branches not merged into the target
branch (reap.requireMerged). A worktree that can't be checked is kept.

A reaped worktree is deleted with its git-ignored files. Its branch is deleted
only if \`git branch -d\` allows it.

Note that ignored files are deleted along with a reaped worktree, apart from .memsearch notes, which are copied out first. Should I have these lines added?`

// a person's send of a real report envelope must stay their bubble (round 6, screen 0201)
const SHOPSCOUT_REPORT =
  'PR #26 is merged: ShopScout now says which source failed and why. Codex found five small issues; two are fixed and three were left. Open the first option for the steps to try it. How does it look on the page?'

test('a queued yes carries the offer from before the three reports', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  const gateFile = path.join(path.dirname(claudeStub.launchLog), 'finish-reports')
  await writeFile(
    path.join(path.dirname(claudeStub.launchLog), 'avatar-refresh.json'),
    JSON.stringify({
      question: REQUEST,
      answer: OFFER,
      inputTokens: 1000,
      refreshReply: '',
      otherReply: 'Queued answer received.',
      gatePrompt: '<inbox-batch',
      gateReply: REPORTS,
      gateFile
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
  await expect(pane.getByText('Ready to watch your jobs.', { exact: true })).toBeVisible({
    timeout: 60_000
  })
  await composer.fill(REQUEST)
  await composer.press('Enter')
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  await expect(pane.getByText(OFFER, { exact: true })).toBeVisible({ timeout: 30_000 })
  const thread = z
    .object({ ok: z.literal(true), result: z.object({ sessionId: z.string() }) })
    .parse(
      await page.evaluate(() => window.api.runtime.call({ method: 'avatar.thread', params: {} }))
    )
  const history = z
    .object({ ok: z.literal(true), result: z.object({ page: z.object({ fence: z.number() }) }) })
    .parse(
      await page.evaluate(
        (sessionId) =>
          window.api.runtime.call({
            method: 'agentSession.history',
            params: { sessionId, direction: 'tail' }
          }),
        thread.result.sessionId
      )
    )
  const wake = structuredAgentSessionMessageSendMutation({
    sessionId: thread.result.sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: history.result.page.fence,
    body: structuredAgentSessionSendBody(
      `<inbox-batch id="abat_reports">${JSON.stringify({
        items: [
          {
            id: 'itm_01MAGFDZBXE7CZVB2BMTAZRJ8W',
            kind: 'ask',
            source: {
              kind: 'ask',
              id: 'ask_8a83c356-103d-430a-a330-341074e016fa',
              worktreeId: 'repo::/workspaces/workday-shopscout/show-failed-sources'
            },
            floor: null,
            blocked: true,
            originalText: SHOPSCOUT_REPORT
          }
        ],
        userActions: []
      })}</inbox-batch>`,
      []
    )
  })
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  expect(
    await page.evaluate(
      (params) => window.api.runtime.call({ method: 'agentSession.send', params }),
      wake
    )
  ).toMatchObject({ ok: true })
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  await expect(pane.locator('button[title="Stop (Esc)"]')).toBeVisible({
    timeout: 30_000
  })
  await composer.fill(YES)
  await composer.press('Enter')
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  await expect(pane.getByRole('list', { name: 'Queued messages', exact: true })).toContainText(YES)
  await writeFile(gateFile, 'finish')
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  await expect(pane.getByText('Queued answer received.', { exact: true })).toBeVisible({
    timeout: 30_000
  })
  const turns = (await readFile(`${claudeStub.launchLog}.avatar-turns`, 'utf8'))
    .trim()
    .split('\n')
    .map((line: string) => JSON.stringify(JSON.parse(line)))
  const reportIndex = turns.findIndex((turn: string) => turn.includes('abat_reports'))
  const yesIndex = turns.findIndex((turn: string) => turn.includes(YES))
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  expect(reportIndex).not.toBe(-1)
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  expect(yesIndex).toBeGreaterThan(reportIndex)
  const delivered = turns[yesIndex]
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  expect(delivered).toContain('<avatar-reply-context>')
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  expect(delivered).toContain(OFFER)
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  expect(delivered).not.toContain('Should I have these lines added?')
  const stored = await page.evaluate(
    (sessionId) =>
      window.api.runtime.call({
        method: 'agentSession.history',
        params: { sessionId, direction: 'tail' }
      }),
    thread.result.sessionId
  )
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  expect(JSON.stringify(stored)).not.toContain('<avatar-reply-context>')
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  await expect(pane.getByText(/^Replied to:/)).toHaveCount(0)
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  await expect(
    pane.getByLabel('Your message', { exact: true }).filter({ hasText: SHOPSCOUT_REPORT })
  ).toBeVisible()
  // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
  await expect(pane.getByText(`Passed to the avatar: ${SHOPSCOUT_REPORT}`)).toHaveCount(0)
  // SAFETY: these are the two supported literal appearance settings.
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(
      (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
      theme
    )
    // SAFETY: verify the real workspace conversation/provider result, not fixture state alone.
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    await pane.getByText(YES, { exact: true }).scrollIntoViewIfNeeded()
    await captureAvatarWorkspace(page, testInfo, `avatar-queued-reply-context-${theme}`)
  }
})
