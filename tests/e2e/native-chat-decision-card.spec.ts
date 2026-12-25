import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import type { AgentSessionHistoryResult } from '../../src/shared/agent-session-wire'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../src/shared/structured-agent-session-mutation'
import { ViewReplyResultSchema } from '../../src/shared/view-spec/view-interaction-record'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { capture } from './helpers/plugin-agent-chat-steps'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

type CliRun = { code: number; stdout: string; stderr: string }

test('a decision card stays one readable row while a draft is typed, and takes one answer from two devices', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.setTimeout(180_000)
  const stubDir = dirname(claudeStub.launchLog)
  await writeFile(join(stubDir, 'visual-cli'), resolve('out/cli/index.js'))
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
  await chatComposer(chat).click()
  await page.keyboard.type('Publish a decision card')
  await chatSendButton(chat).click()

  const card = chat.locator('[data-view-card]')
  await expect(card.getByRole('heading', { name: 'First plan' })).toBeVisible({ timeout: 60_000 })
  const viewId = await card.getAttribute('data-view-card')
  const composer = chat.locator('.cm-content[role="textbox"]')
  await composer.click()
  await page.keyboard.type('Keep this draft')

  await writeFile(join(stubDir, 'revise-decision-card'), '')
  await expect(chat.getByText('The decision card is ready.')).toBeVisible({ timeout: 90_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)

  await expect(card).toHaveCount(1)
  await expect(card).toHaveAttribute('data-view-card', viewId ?? '')
  await expect(card.getByRole('heading', { name: 'Latest plan' })).toBeVisible()
  await expect(card.getByText('Ship the release now, or wait a day?')).toBeVisible()
  await expect(card.getByText('Ship now / Wait a day')).toBeVisible()
  await expect(card.getByText('Answer in a message.')).toBeVisible()
  await expect(card.getByRole('button')).toHaveCount(0)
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

    // Both devices answer at once, then the one that lost its reply asks again.
    const answer = (actionId: string) => {
      const method = 'agentSession.view.reply'
      const fields = { viewId, expectedVersion: 2, actionId, values: {} }
      return {
        method,
        params: {
          ...fields,
          envelope: {
            sessionId,
            clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
            expectedRuntimeFence: history.page.fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method,
              sessionId,
              fields
            })
          }
        }
      }
    }
    const [ship, wait] = [answer('ship'), answer('wait')]
    const answered = await Promise.all([
      page.evaluate((request) => window.api.runtime.call(request), ship),
      phone.request(wait.method, wait.params)
    ])
    const outcomes = answered.map((response) =>
      ViewReplyResultSchema.parse('result' in response ? response.result : null)
    )
    const accepted = outcomes.find((outcome) => outcome.ok)?.reply
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1)
    expect(outcomes.find((outcome) => !outcome.ok)).toMatchObject({
      reason: 'answered',
      reply: accepted
    })
    const won = accepted?.actionId === 'ship' ? ship : wait
    expect(await phone.call(won.method, won.params)).toMatchObject({
      ok: true,
      replayed: true,
      reply: accepted
    })

    const sent = `My answer to "Latest plan": ${accepted?.actionLabel}`
    const answers = chat.locator('[data-chat-row="user"]').filter({ hasText: 'My answer to' })
    await expect(answers).toHaveCount(1)
    await expect(answers).toContainText(sent)
    await expect(card.getByText('Answer in a message.')).toHaveCount(0)
    await expect(card.getByText(accepted?.actionLabel ?? '', { exact: true })).toBeVisible()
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
