import { randomUUID } from 'node:crypto'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { SUPPORTED, test } from './helpers/structured-claude-stub'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../../mobile/src/transport/mobile-runtime-client-capabilities'
import { AGENT_SESSION_PROMPT_SUGGESTION_CLIENT_CAPABILITY } from '../../src/shared/agent-session-prompt-suggestion'
import {
  createStructuredAgentSessionId,
  structuredAgentSessionCreateParams
} from '../../src/shared/structured-agent-session-create'
import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../src/shared/agent-session-wire'

const SUGGESTION = 'Add a focused regression test.'

async function readLive(phone: PairedMobileClient, sessionId: string) {
  const errors: string[] = []
  const frames: AgentSessionSubscribeEvent[] = []
  await phone.subscribe<AgentSessionSubscribeEvent>(
    'agentSession.subscribe',
    { sessionId },
    {
      onResponse: (reply) => {
        if (reply.ok) {
          frames.push(reply.result)
        } else {
          errors.push(reply.error.message)
        }
      },
      onError: (error) => errors.push(error.message)
    }
  )
  await expect.poll(() => frames.some((frame) => frame.type === 'snapshot')).toBe(true)
  expect(errors).toEqual([])
  return frames
}

test('only the opted-in phone sees the Claude SDK suggestion, outside transcript history', async ({
  quirkyPage: page,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    (command) =>
      window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
    buildFakeAgentCommandOverride(claudeStub.command)
  )
  const sessionId = createStructuredAgentSessionId('claude', randomUUID)
  const offer = await createDesktopMobilePairingOffer(page)
  const phone = pairMobileClient(offer)
  const older = pairMobileClient(
    offer,
    MOBILE_RUNTIME_CLIENT_CAPABILITIES.filter(
      (capability) => capability !== AGENT_SESSION_PROMPT_SUGGESTION_CLIENT_CAPABILITY
    )
  )
  try {
    // The capable phone creates at rest. An eager create would start Claude before it has readers.
    const created = await phone.request(
      'agentSession.create',
      structuredAgentSessionCreateParams({
        sessionId,
        worktree: `id:${worktreeId}`,
        agent: 'claude',
        randomUuid: randomUUID
      })
    )
    expect(created).toMatchObject({ ok: true, result: { ok: true } })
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
    const currentFrames = await readLive(phone, sessionId)
    const legacyFrames = await readLive(older, sessionId)
    const chat = chatView(page)
    await chatComposer(chat).click()
    await page.keyboard.type('Show the next-message suggestion')
    await page.keyboard.press('Enter')
    await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
    await expect
      .poll(() =>
        currentFrames.find(
          (frame) => frame.type === 'batch' && frame.promptSuggestion?.text === SUGGESTION
        )
      )
      .toBeDefined()
    const history = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
      sessionId,
      direction: 'tail'
    })
    if (!history.ok) {
      throw new Error('Could not read the completed chat')
    }
    const latest = history.page.latestTurn
    expect(latest?.turn).toMatchObject({ state: 'completed', outcome: 'success' })
    expect(currentFrames).toContainEqual(
      expect.objectContaining({
        promptSuggestion: { turnItemId: latest?.itemId, text: SUGGESTION }
      })
    )
    expect(JSON.stringify(history.page.items)).not.toContain(SUGGESTION)
    expect(legacyFrames.some((frame) => 'promptSuggestion' in frame)).toBe(false)
  } finally {
    phone.dispose()
    older.dispose()
  }
})
