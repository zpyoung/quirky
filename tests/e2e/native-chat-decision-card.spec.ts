import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { AgentSessionHistoryResult } from '../../src/shared/agent-session-wire'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../src/shared/structured-agent-session-mutation'
import { ViewReplyResultSchema } from '../../src/shared/view-spec/view-interaction-record'
import {
  answerRows,
  askForDecision,
  composerText,
  expectDecisionTurnDone,
  letStubPublishDecisions,
  reviseDecision,
  showChatTab
} from './helpers/decision-card-chat'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { capture } from './helpers/plugin-agent-chat-steps'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

type CliRun = { code: number; stdout: string; stderr: string }

test('a decision card stays one readable row while a draft is typed, and takes one answer from two devices', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.setTimeout(180_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await letStubPublishDecisions(page, claudeStub)
  const sessionId = await createChatOnHost(page, worktreeId)
  const chat = await showChatTab(page, worktreeId, sessionId)
  await askForDecision(page, chat)

  const card = chat.locator('[data-view-card]')
  await expect(card.getByRole('heading', { name: 'First plan' })).toBeVisible({ timeout: 60_000 })
  const viewId = await card.getAttribute('data-view-card')
  const composer = composerText(chat)
  await composer.click()
  await page.keyboard.type('Keep this draft')

  await reviseDecision(claudeStub)
  await expectDecisionTurnDone(chat)

  await expect(card).toHaveCount(1)
  await expect(card).toHaveAttribute('data-view-card', viewId ?? '')
  await expect(card.getByRole('heading', { name: 'Latest plan' })).toBeVisible()
  await expect(card.getByText('All checks passed.')).toBeVisible()
  await expect(card.getByRole('button')).toHaveText(['Ship now', 'Wait a day'])
  await expect(composer).toHaveText('Keep this draft')
  await capture(page, testInfo, 'decision-card')

  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    const history = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: 25
    })
    const shown = history.page.items.flatMap(({ body }) => (body.kind === 'visual' ? [body] : []))
    expect(shown).toEqual([expect.objectContaining({ viewId, version: 2 })])
    expect(JSON.parse(shown[0]?.spec.head ?? 'null')).toMatchObject({ title: 'Latest plan' })
    expect(shown[0]?.spec.head).toContain('Ship now / Wait a day')
    expect(shown[0]?.spec.head).not.toContain('"button"')
    expect(await phone.request('agentSession.view.get', { sessionId, viewId })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })

    // Two rapid clicks here and an answer from the phone, all at once.
    const method = 'agentSession.view.reply'
    const fields = { viewId, expectedVersion: 2, actionId: 'wait', values: {} }
    const params = {
      ...fields,
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: history.page.fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
      }
    }
    // Held first, so a card the phone has already answered leaves nothing to wait for.
    const ship = await card.getByRole('button', { name: 'Ship now' }).elementHandle()
    const [, fromPhone] = await Promise.all([
      ship?.evaluate((button) => {
        for (let click = 0; click < 2; click += 1) {
          button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        }
      }),
      phone.call<unknown>(method, params)
    ])
    const outcome = ViewReplyResultSchema.parse(fromPhone)
    const accepted = outcome.reply
    expect(accepted).toMatchObject(
      outcome.ok ? { actionLabel: 'Wait a day' } : { actionLabel: 'Ship now' }
    )
    // The phone lost its reply and asks again.
    expect(await phone.call<unknown>(method, params)).toMatchObject(
      outcome.ok ? { ok: true, replayed: true, reply: accepted } : { reason: 'answered' }
    )

    await expect(answerRows(chat)).toHaveCount(1)
    await expect(answerRows(chat)).toContainText(
      `My answer to "Latest plan": ${accepted?.actionLabel}`
    )
    await expect(card.locator('[data-view-answer="answered"]')).toContainText(
      `Answered: ${accepted?.actionLabel}`
    )
    await expect(card.locator('[data-chosen]')).toHaveText(accepted?.actionLabel ?? '')
    await expect(card.getByRole('button')).toHaveCount(0)
    await expect(composer).toHaveText('Keep this draft')
    await capture(page, testInfo, 'decision-card-answered')
  } finally {
    phone.dispose()
  }

  const runs = (await readFile(`${claudeStub.launchLog}.visual`, 'utf8'))
    .trim()
    .split('\n')
    .map((line): CliRun => JSON.parse(line))
  expect(runs.map((run) => run.code === 0)).toEqual([true, true, false, true])
  expect(runs[2]?.stdout).toContain('stale-version')
  expect(JSON.parse(runs[3]?.stdout ?? 'null').result).toMatchObject({
    viewId,
    version: 1,
    replayed: true
  })
})
