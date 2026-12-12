import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@stablyai/playwright-test'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import {
  captureChatScreenshot,
  chatComposer,
  chatTab,
  chatView,
  sendChatPrompt
} from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import {
  SUPPORTED,
  createChatOnHost,
  test,
  type ClaudeStub
} from './helpers/structured-claude-stub'
import type { AgentJournalRenderItem } from '../../src/shared/agent-session-journal-types'
import type { AgentSessionReadPositionReply } from '../../src/shared/agent-session-read-position'
import type { AgentSessionHistoryResult } from '../../src/shared/agent-session-wire'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../src/shared/structured-agent-session-send-mutation'

async function useClaudeStub(page: Page, claudeStub: ClaudeStub): Promise<string> {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: command }
    })
  }, buildFakeAgentCommandOverride(claudeStub.command))
  return worktreeId
}

async function setWorkDetail(page: Page, workDetail: 'compact' | 'detailed'): Promise<void> {
  await page.evaluate(async (value) => {
    await window.__store?.getState().updateSettings({
      nativeChatAppearance: { workDetail: value }
    })
  }, workDetail)
}

/** What each transcript row in a turn is, in order: a stamp, a bubble by whose it is, or a run. */
function rowKinds(turn: Locator): Promise<string[]> {
  return turn
    .locator('[data-chat-row="stamp"], [data-chat-bubble], [data-work-run]')
    .evaluateAll((rows) =>
      rows.map((row) =>
        row instanceof HTMLElement && row.dataset.chatBubble
          ? row.dataset.chatBubble
          : row.hasAttribute('data-work-run')
            ? 'run'
            : 'stamp'
      )
    )
}

function runToggle(run: Locator): Locator {
  return run.locator('button[aria-expanded]').first()
}

function turnWith(chat: Locator, text: string): Locator {
  return chat.locator('section[data-turn-key]').filter({ hasText: text })
}

test('draws bubbles, paused stamps and folded work runs, and keeps a failed step in view', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await page.setViewportSize({ width: 1280, height: 900 })
  const worktreeId = await useClaudeStub(page, claudeStub)
  await setWorkDetail(page, 'compact')
  const sessionId = await createChatOnHost(page, worktreeId)
  await (await chatTab(page, worktreeId, sessionId)).click()
  const chat = chatView(page)

  await sendChatPrompt(page, chat, 'Replay the skills map')
  await expect(chat.getByText('The picker and the library read the same files.')).toBeVisible({
    timeout: 30_000
  })
  const mapTurn = turnWith(chat, 'Replay the skills map')
  // SC-1 and SC-3: a stamp for the first turn, the owner's bubble, then prose and the run between.
  await expect
    .poll(() => rowKinds(mapTurn))
    .toEqual(['stamp', 'owner', 'agent', 'run', 'agent', 'agent'])
  await expect(mapTurn.locator('[data-chat-bubble="agent"]').first()).toContainText(
    'Reading how native chat ships skills.'
  )
  // SC-4: a settled run in Compact is one folded line with its counts.
  const mapRun = mapTurn.locator('[data-work-run]')
  await expect(runToggle(mapRun)).toHaveAttribute('aria-expanded', 'false')
  await expect(runToggle(mapRun)).toContainText(/thought, ran 4 commands/i)
  await expect(mapRun.locator('[data-run-step]')).toHaveCount(0)
  await captureChatScreenshot(page, testInfo, 'transcript-compact-folded-run')

  await runToggle(mapRun).click()
  await expect(runToggle(mapRun)).toHaveAttribute('aria-expanded', 'true')
  await expect(mapRun.locator('[data-run-step]')).toHaveCount(5)
  await expect(mapRun.locator('[data-run-step="tool"]')).toHaveCount(4)
  await expect(mapRun.locator('[data-run-step]').first()).not.toHaveAttribute(
    'data-run-step',
    'tool'
  )

  // SC-3: a turn moments later gets no stamp of its own.
  await sendChatPrompt(page, chat, 'Replay the failing checks')
  await expect(chat.getByText('One check failed: shared-skills.')).toBeVisible({ timeout: 30_000 })
  await expect(chat.locator('[data-chat-row="stamp"]')).toHaveCount(1)
  const checksTurn = turnWith(chat, 'Replay the failing checks')
  await expect.poll(() => rowKinds(checksTurn)).toEqual(['owner', 'agent', 'run', 'agent'])

  // SC-5: in Compact the run shows only its failed step, open on its output.
  const checksRun = checksTurn.locator('[data-work-run]')
  await expect(runToggle(checksRun)).toHaveAttribute('aria-expanded', 'false')
  await expect(runToggle(checksRun)).toContainText('1 failed')
  await expect(checksRun.locator('[data-run-step]')).toHaveCount(1)
  const failed = checksRun.locator('[data-step-failed]')
  await expect(failed.locator('details')).toHaveAttribute('open', '')
  await expect(failed).toContainText('pnpm vitest run src/main/native-chat/shared-skills')
  await expect(failed).toContainText('FAIL shared-skills.test.ts')
  const showMore = checksRun.getByRole('button', { name: 'Show 7 more steps', exact: true })
  await expect(showMore).toBeVisible()
  await captureChatScreenshot(page, testInfo, 'transcript-compact-failed-step')

  // SC-6: Detailed lists every step and opens only the failed step's output.
  await setWorkDetail(page, 'detailed')
  await expect(checksRun.locator('[data-run-step]')).toHaveCount(8)
  await expect(checksRun.locator('[data-run-step]').nth(5)).toHaveAttribute(
    'data-step-failed',
    'true'
  )
  await expect(checksRun.locator('details[open]')).toHaveCount(1)
  await expect(checksRun.locator('[data-step-failed] details')).toHaveAttribute('open', '')
  await expect(showMore).toHaveCount(0)
  await captureChatScreenshot(page, testInfo, 'transcript-detailed')

  await setWorkDetail(page, 'compact')
  await expect(checksRun.locator('[data-run-step]')).toHaveCount(1)
  await showMore.click()
  await expect(checksRun.locator('[data-run-step]')).toHaveCount(8)
})

test('opens a code reply full size and returns focus when Escape closes it', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await page.setViewportSize({ width: 1280, height: 900 })
  const worktreeId = await useClaudeStub(page, claudeStub)
  const sessionId = await createChatOnHost(page, worktreeId)
  await (await chatTab(page, worktreeId, sessionId)).click()
  const chat = chatView(page)

  await sendChatPrompt(page, chat, 'Replay a wide code reply')
  const short = chat.locator('[data-chat-bubble="agent"]').filter({ hasText: 'Short note.' })
  const wide = chat.locator('[data-chat-bubble="agent"]').filter({ hasText: 'Here is the line:' })
  await expect(wide).toBeVisible({ timeout: 30_000 })
  // SC-2: wide content takes the column while a short reply stays content-sized.
  const shortBox = await short.boundingBox()
  const wideBox = await wide.boundingBox()
  expect(shortBox && wideBox && wideBox.width > shortBox.width * 2).toBe(true)
  await captureChatScreenshot(page, testInfo, 'transcript-wide-code-bubble')

  const open = wide.getByRole('button', { name: 'Open full size' })
  await open.click()
  const dialog = page.locator('[data-chat-full-size]')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(`const wide = '${'w'.repeat(125)}'`)
  await expect(dialog.getByRole('button', { name: /Copy/ }).first()).toBeVisible()
  // the dialog and its scrim fade in from opacity 0, which toBeVisible still counts as visible.
  await Promise.all(
    [dialog, page.locator('[data-slot="dialog-overlay"]').last()].map((layer) =>
      layer.evaluate((element) =>
        Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished))
      )
    )
  )
  await expect(dialog).toHaveCSS('opacity', '1')
  // full size means the window's room, not a modal only as tall as one line of code
  const dialogBox = await dialog.boundingBox()
  expect(dialogBox!.width).toBeGreaterThan(1280 * 0.9)
  expect(dialogBox!.height).toBeGreaterThan(900 * 0.9)
  await captureChatScreenshot(page, testInfo, 'transcript-full-size-code')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(open).toBeFocused()
})

test('desktop find counts a match only a folded step holds and opens that step', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await page.setViewportSize({ width: 1280, height: 900 })
  const worktreeId = await useClaudeStub(page, claudeStub)
  await setWorkDetail(page, 'compact')
  const sessionId = await createChatOnHost(page, worktreeId)
  await (await chatTab(page, worktreeId, sessionId)).click()
  const chat = chatView(page)

  await sendChatPrompt(page, chat, 'Replay the skills map')
  await expect(chat.getByText('The picker and the library read the same files.')).toBeVisible({
    timeout: 30_000
  })
  const run = chat.locator('[data-work-run]')
  await expect(runToggle(run)).toHaveAttribute('aria-expanded', 'false')

  // SC-15: "SkillFileSheet" is only in the third command's folded output, twice.
  await chatComposer(chat).click()
  await page.keyboard.press('ControlOrMeta+f')
  const bar = chat.locator('[data-native-chat-find-bar]')
  await bar.getByRole('textbox', { name: 'Find in chat' }).fill('SkillFileSheet')
  await expect(bar).toContainText('1/2')
  const step = run
    .locator('[data-run-step="tool"]')
    .filter({ hasText: 'rg -ln SkillFile src/renderer' })
  await expect(step.locator('details')).toHaveAttribute('open', '')
  await expect(step).toContainText('SkillFileSheet.tsx')
  await expect
    .poll(() =>
      page.evaluate(() => {
        const ranges = [...(CSS.highlights.get('chat-find-active-match') ?? [])]
        return ranges.map((range) => range.toString())
      })
    )
    .toEqual(['SkillFileSheet'])
  await captureChatScreenshot(page, testInfo, 'transcript-find-folded-step')
  // The open bar leaves the first turn's stamp in view instead of covering it.
  await chat.locator('[data-native-chat-scroll]').evaluate((element) => {
    element.scrollTop = 0
  })
  const stampBox = await chat.locator('[data-chat-row="stamp"] time').first().boundingBox()
  const barBox = await bar.boundingBox()
  expect(stampBox!.y).toBeGreaterThanOrEqual(barBox!.y + barBox!.height)

  await bar.getByRole('button', { name: 'Next match' }).click()
  await expect(bar).toContainText('2/2')
  await bar.getByRole('button', { name: 'Close' }).click()
  await expect(bar).toHaveCount(0)
})

function replyItem(items: readonly AgentJournalRenderItem[], text: string) {
  return items.find(
    (item) =>
      item.body.kind === 'message' &&
      item.body.role === 'assistant' &&
      item.body.blocks.some((block) => block.type === 'text' && block.text === text)
  )
}

async function readTail(phone: PairedMobileClient, sessionId: string) {
  const history = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
    sessionId,
    direction: 'tail'
  })
  if (!history.ok) {
    throw new Error('Could not read the chat')
  }
  return history.page
}

test('the unread line sits above the first reply the phone has not read, then goes', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await page.setViewportSize({ width: 1280, height: 900 })
  const worktreeId = await useClaudeStub(page, claudeStub)
  const sessionId = await createChatOnHost(page, worktreeId)
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    // The desktop never shows the chat while the replies arrive, so only the phone reads them.
    await expect(chatView(page)).toBeHidden()
    const opened = await readTail(phone, sessionId)
    if (opened.fence === undefined) {
      throw new Error('The host sent no fence to write against')
    }
    const send = structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: opened.fence,
      body: structuredAgentSessionSendBody('Write four replies while I am away', [])
    })
    await phone.call('agentSession.send', send)
    await expect
      .poll(async () => (await readTail(phone, sessionId)).latestTurn?.turn.state, {
        timeout: 30_000
      })
      .toBe('completed')
    const settled = await readTail(phone, sessionId)
    const [two, three, four] = ['Reply two.', 'Reply three.', 'Reply four.'].map((text) => {
      const item = replyItem(settled.items, text)
      if (!item) {
        throw new Error(`The journal has no "${text}"`)
      }
      return item
    })

    // SC-16: the phone reads the first two replies.
    await phone.call('agentSession.markRead', {
      sessionId,
      position: {
        epoch: settled.epoch,
        itemId: two.itemId,
        position: { sequence: two.sequence, index: two.sequenceIndex ?? 0 }
      }
    })
    const place = await phone.call<AgentSessionReadPositionReply>('agentSession.readPosition', {
      sessionId
    })
    expect(place.position?.itemId).toBe(two.itemId)
    expect(place.firstUnreadReplyItemId).toBe(three.itemId)

    await (await chatTab(page, worktreeId, sessionId)).click()
    const chat = chatView(page)
    await expect(chat.getByText('Reply four.', { exact: true })).toBeVisible({ timeout: 30_000 })
    const unread = chat.getByRole('separator', { name: 'New', exact: true })
    await expect(unread).toHaveCount(1)
    await expect(unread.locator('xpath=following-sibling::*[1]')).toContainText('Reply three.')
    await expect(unread.locator('xpath=preceding-sibling::*[1]')).toContainText('Reply two.')
    await captureChatScreenshot(page, testInfo, 'transcript-unread-line')

    // Desktop shows replies three and four, so the host's place advances to the last.
    await expect
      .poll(
        async () =>
          (
            await phone.call<AgentSessionReadPositionReply>('agentSession.readPosition', {
              sessionId
            })
          ).position?.itemId,
        { timeout: 30_000 }
      )
      .toBe(four.itemId)

    await page.reload()
    await waitForSessionReady(page)
    await (await chatTab(page, worktreeId, sessionId)).click()
    await expect(chatView(page).getByText('Reply four.', { exact: true })).toBeVisible({
      timeout: 30_000
    })
    await expect(chatView(page).getByRole('separator', { name: 'New', exact: true })).toHaveCount(0)
    await captureChatScreenshot(page, testInfo, 'transcript-unread-line-gone')
  } finally {
    phone.dispose()
  }
})
