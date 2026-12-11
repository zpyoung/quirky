import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Page } from '@stablyai/playwright-test'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../src/shared/agent-session-caller-env'
import { expect } from './helpers/quirky-app'
import { parseHoldKey } from '../../src/shared/avatar/avatar-hold-keys'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import {
  createDesktopMobilePairingOffer,
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'
import type { NeedsYouItem } from '../../src/shared/needs-you/needs-you-types'
import type { NeedsYouSnapshotResult } from '../../src/shared/rpc-contract/needs-you-params'

const PREFLIGHT_PROMPT = 'Ask before running the preflight'
const execFileAsync = promisify(execFile)

async function openChatTab(page: Page, worktreeId: string, sessionId: string): Promise<void> {
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  let tabId: string | undefined
  await expect.poll(async () => (tabId = await readTabId()), { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabId}"]`).click()
}

async function typeChatMessage(page: Page, text: string): Promise<void> {
  await chatComposer(chatView(page)).click()
  await page.keyboard.type(text)
}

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
  await openChatTab(page, worktreeId, sessionId)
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
    const send = async (text: string): Promise<void> => {
      await typeChatMessage(page, text)
      await chatComposer(chat).press('Enter')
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

    await typeChatMessage(page, PREFLIGHT_PROMPT)
    const pairingNotice = page.getByText('Phone paired', { exact: true })
    await expect(pairingNotice).toBeVisible()
    await chatSendButton(chat).click()
    await expect(pairingNotice).toBeVisible()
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

test('a paired desktop submits a docked CLI ask to the host that owns the chat', async ({
  electronApp,
  quirkyPage: host,
  claudeStub
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(host)
  const worktreeId = await waitForActiveWorktree(host)
  await host.evaluate(
    (command) =>
      window.__store!.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
    buildFakeAgentCommandOverride(claudeStub.command)
  )
  const sessionId = await createChatOnHost(host, worktreeId)
  await openChatTab(host, worktreeId, sessionId)
  await typeChatMessage(host, 'Start the fixture chat')
  await chatSendButton(chatView(host)).click()
  await expect(chatView(host).getByText('Stub reply.', { exact: true })).toBeVisible({
    timeout: 30_000
  })

  const client = await launchPairedElectronClient(
    await createRuntimeDesktopPairingOffer(host),
    testInfo,
    'Ask owner'
  )
  try {
    await client.page.waitForFunction(
      (id) =>
        window.__store
          ?.getState()
          .allWorktrees()
          .some((worktree) => worktree.id === id),
      worktreeId,
      { timeout: 30_000 }
    )
    await client.page.evaluate(
      ({ id, environmentId }) =>
        window.__store!.getState().setActiveWorktree(id, `runtime:${environmentId}`),
      { id: worktreeId, environmentId: client.environmentId }
    )
    await openChatTab(client.page, worktreeId, sessionId)
    const remoteChat = chatView(client.page)
    await expect(remoteChat.getByText('Stub reply.', { exact: true })).toBeVisible()

    const { home, profile } = await electronApp.evaluate(({ app }) => ({
      home: app.getPath('home'),
      profile: app.getPath('userData')
    }))
    const cli = async (...args: string[]): Promise<unknown[]> => {
      const { stdout } = await execFileAsync(
        process.execPath,
        [join(process.cwd(), 'out', 'cli', 'index.js'), 'ask', ...args],
        {
          env: {
            HOME: home,
            QUIRKY_USER_DATA_PATH: profile,
            [QUIRKY_AGENT_SESSION_ID_ENV]: sessionId
          },
          timeout: 15_000
        }
      )
      return stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    }
    const question = 'What should the fixture release notes say?'
    const [registered] = await cli(
      '--spec',
      JSON.stringify({ questions: [{ id: 'notes', type: 'text', question }] }),
      '--chunk-ms',
      '1'
    )
    if (
      typeof registered !== 'object' ||
      registered === null ||
      !('status' in registered) ||
      registered.status !== 'registered' ||
      !('askId' in registered) ||
      typeof registered.askId !== 'string'
    ) {
      throw new Error(`The owner CLI did not register the ask: ${JSON.stringify(registered)}`)
    }

    const remoteField = remoteChat.getByRole('textbox', { name: question, exact: true })
    const ownerField = chatView(host).getByRole('textbox', { name: question, exact: true })
    await expect(remoteField).toBeVisible()
    await expect(ownerField).toBeVisible()
    const value = 'The answer was submitted from the paired desktop.'
    await remoteField.fill(value)
    await remoteChat.getByRole('button', { name: 'Submit', exact: true }).click()
    expect(await cli('wait', '--id', registered.askId, '--chunk-ms', '5000')).toMatchObject([
      {
        askId: registered.askId,
        status: 'answered',
        answers: { notes: { value, source: 'input' } },
        skipped: []
      }
    ])
    await expect(remoteField).toHaveCount(0)
    await expect(ownerField).toHaveCount(0)
  } finally {
    await client.dispose()
  }
})
