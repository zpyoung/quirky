import { expect } from './helpers/quirky-app'
import { parseHoldKey } from '../../src/shared/avatar/avatar-hold-keys'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'
import type { NeedsYouItem } from '../../src/shared/needs-you/needs-you-types'
import type { NeedsYouSnapshotResult } from '../../src/shared/rpc-contract/needs-you-params'

const PREFLIGHT_PROMPT = 'Ask before running the preflight'

test('the paired phone alert and desktop inbox point to the same single-use chat request', async ({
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
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    let streamReady = false
    const alerts = new Set<string>()
    const streamErrors: string[] = []
    await phone.subscribe<{ type: string; needsYouItemId?: string }>(
      'notifications.subscribe',
      { includeDesktopSuppressed: true },
      {
        onResponse: (reply) => {
          if (!reply.ok) {
            streamErrors.push(reply.error.message)
          } else if (reply.result.type === 'ready') {
            streamReady = true
          } else if (reply.result.needsYouItemId) {
            alerts.add(reply.result.needsYouItemId)
          }
        },
        onError: (error) => streamErrors.push(error.message)
      }
    )
    await expect.poll(() => streamReady).toBe(true)
    const send = async (text: string, checkPointer = false): Promise<void> => {
      const composer = chatComposer(chat)
      await composer.click()
      await page.keyboard.type(text)
      if (checkPointer) {
        await chatSendButton(chat).click({ trial: true })
      }
      await composer.press('Enter')
    }
    const waitForPrompt = async (kind: string): Promise<NeedsYouItem> => {
      let current: NeedsYouItem | undefined
      await expect
        .poll(
          async () => {
            const snapshot = await phone.call<NeedsYouSnapshotResult>('needsYou.snapshot')
            current = snapshot.items.find(
              (item) => item.source.id === sessionId && item.source.kind === kind
            )
            return current?.id
          },
          { timeout: 30_000 }
        )
        .toBeTruthy()
      if (!current) {
        throw new Error(`Needs you did not record ${kind}`)
      }
      return current
    }

    await expect(page.getByText('Phone paired', { exact: true })).toBeVisible()
    await send(PREFLIGHT_PROMPT, true)
    const approval = await waitForPrompt('chat-approval')
    await expect.poll(() => alerts.has(approval.id)).toBe(true)
    await expect(page.locator('[data-rail-tool="needs-you"]')).toBeVisible()
    await page.locator('[data-rail-tool="needs-you"]').click()
    const row = page.locator('[data-needs-you-row]').filter({ hasText: 'printf preflight' })
    await expect(row).toBeVisible()
    expect(approval.answerOptions?.map((option) => option.id)).toEqual(['allow', 'deny'])
    const answer = (itemId: string, optionId: string) =>
      phone.request('needsYou.answer', { itemId, optionId, surface: 'phone' })
    expect(await answer(approval.id, 'allowForSession')).toMatchObject({ ok: false })
    const competing = await Promise.all([
      answer(approval.id, 'allow'),
      answer(approval.id, 'allow')
    ])
    expect(competing.filter((reply) => reply.ok)).toHaveLength(1)
    expect(competing.find((reply) => !reply.ok)).toMatchObject({
      error: { data: { reason: 'item_already_resolved' } }
    })
    await expect(chat.getByText('Preflight approved.')).toBeVisible({ timeout: 30_000 })
    await expect(row.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)

    await send(PREFLIGHT_PROMPT)
    const next = await waitForPrompt('chat-approval')
    expect(next.id).not.toBe(approval.id)
    expect(await answer(approval.id, 'allow')).toMatchObject({ ok: false })
    expect(await answer(next.id, 'deny')).toMatchObject({ ok: true })
    await expect(chat.getByText('Preflight denied.')).toBeVisible({ timeout: 30_000 })

    await send('Ask for my release preference')
    const question = await waitForPrompt('chat-question')
    await expect.poll(() => alerts.has(question.id)).toBe(true)
    const key = parseHoldKey(question.holdKey)
    const stamp = question.source.chatPrompt
    if (key?.kind !== 'chat-prompt' || !stamp) {
      throw new Error('The question has no journal identity')
    }
    const chatAnswer = {
      chatPrompt: { sessionId, promptId: key.promptId, ...stamp },
      surface: 'phone',
      answers: [{ questionId: 'q1', optionIds: ['q1:choice-1'] }]
    }
    expect(
      await phone.request('needsYou.answer', {
        ...chatAnswer,
        chatPrompt: { ...chatAnswer.chatPrompt, revision: stamp.revision + 1 }
      })
    ).toMatchObject({ ok: false, error: { data: { reason: 'item_already_resolved' } } })
    expect(await phone.request('needsYou.answer', chatAnswer)).toMatchObject({
      ok: true,
      result: { item: { id: question.id } }
    })
    await expect(chat.getByText('Release preference answered.')).toBeVisible({ timeout: 30_000 })
    expect(streamErrors).toEqual([])
  } finally {
    phone.dispose()
  }
})
