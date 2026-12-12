import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@stablyai/playwright-test'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import {
  captureChatScreenshot,
  chatComposer,
  chatStamps,
  chatTab,
  chatView,
  isolatedHostClock,
  sendChatPrompt,
  type ChatStamp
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
import {
  NATIVE_CHAT_STAMP_GAP_MS,
  formatNativeChatStamp,
  interpolateNativeChatCopy,
  nativeChatLocalDay,
  nativeChatTimeStamps
} from '../../src/shared/native-chat-transcript-stamps'
import {
  formatNativeChatStepDuration,
  nativeChatWorkRunDurationMs,
  nativeChatWorkRunStepDurationMs
} from '../../src/shared/native-chat-work-run-duration'
import type { NativeChatWorkRunStep } from '../../src/shared/native-chat-work-run-steps'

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

/**
 * The starts the host persisted for each turn in a journal page, in journal order: the
 * provider turn-open `startedAt` the stamp is drawn from, falling back to the earlier
 * send-acceptance `requestedAt` — the precedence `chat-turns` projects onto a turn.
 */
function persistedTurnStarts(items: readonly AgentJournalRenderItem[]): number[] {
  const byTurn = new Map<string, { sequence: number; at: number }>()
  for (const item of items) {
    if (item.body.kind !== 'turn') {
      continue
    }
    const at = item.body.startedAt ?? item.body.requestedAt
    if (at === undefined) {
      continue
    }
    byTurn.set(item.body.turnId, { sequence: item.sequence, at })
  }
  return [...byTurn.values()].sort((a, b) => a.sequence - b.sequence).map((start) => start.at)
}

/** The stamps the shared rules draw for persisted starts, as the renderer formats them. */
async function expectedJournalStamps(page: Page, starts: readonly number[]): Promise<ChatStamp[]> {
  const locale = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().locale)
  const stamps = nativeChatTimeStamps(starts.map((at, index) => ({ turnKey: String(index), at })))
  return starts.flatMap((at, index) => {
    const stamp = stamps.get(String(index))
    return stamp
      ? [
          {
            text: formatNativeChatStamp(stamp, {
              translate: interpolateNativeChatCopy,
              locale
            }),
            dateTime: new Date(at).toISOString()
          }
        ]
      : []
  })
}

async function sendViaPhone(phone: PairedMobileClient, sessionId: string, text: string) {
  const opened = await readTail(phone, sessionId)
  if (opened.fence === undefined) {
    throw new Error('The host sent no fence to write against')
  }
  await phone.call(
    'agentSession.send',
    structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: opened.fence,
      body: structuredAgentSessionSendBody(text, [])
    })
  )
}

/** Waits until the journal holds `count` of the stub's plain replies. */
async function waitForStubReplies(
  phone: PairedMobileClient,
  sessionId: string,
  count: number
): Promise<void> {
  await expect
    .poll(
      async () =>
        (await readTail(phone, sessionId)).items.filter(
          (item) =>
            item.body.kind === 'message' &&
            item.body.role === 'assistant' &&
            item.body.blocks.some((block) => block.type === 'text' && block.text === 'Stub reply.')
        ).length,
      { timeout: 30_000 }
    )
    .toBe(count)
}

/** A fixed local clock reading on 2026-01-15, for the isolated-clock tests below. */
function localClockAt(day: number, hour: number, minute: number): number {
  return new Date(2026, 0, day, hour, minute, 0, 0).getTime()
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

  // SC-3 exact: read the starts the host persisted. The first turn's stamp names its start
  // exactly, and the second turn follows within the thirty-minute gap on the same local day,
  // so it adds no stamp. The same stamp reads back after a real reload.
  const stampsBeforeReload = await chatStamps(chat)
  expect(stampsBeforeReload).toHaveLength(1)
  const stampPhone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  let expectedStamps: ChatStamp[] = []
  try {
    const starts = persistedTurnStarts((await readTail(stampPhone, sessionId)).items)
    const [firstStart, secondStart] = starts
    if (firstStart === undefined || secondStart === undefined) {
      throw new Error('The journal has fewer than the two turns this test sent')
    }
    expect(secondStart - firstStart).toBeLessThan(NATIVE_CHAT_STAMP_GAP_MS)
    expect(nativeChatLocalDay(secondStart)).toBe(nativeChatLocalDay(firstStart))
    expect(
      nativeChatTimeStamps([
        { turnKey: 'first', at: firstStart },
        { turnKey: 'second', at: secondStart }
      ]).size
    ).toBe(1)
    expectedStamps = await expectedJournalStamps(page, starts)
    expect(stampsBeforeReload).toEqual(expectedStamps)
  } finally {
    stampPhone.dispose()
  }
  await page.reload()
  await waitForSessionReady(page)
  await (await chatTab(page, worktreeId, sessionId)).click()
  await expect.poll(() => chatStamps(chatView(page))).toEqual(expectedStamps)
  await captureChatScreenshot(page, testInfo, 'transcript-stamp-survives-reload')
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
  await captureChatScreenshot(page, testInfo, 'transcript-full-size-code')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(open).toBeFocused()
  await captureChatScreenshot(page, testInfo, 'transcript-full-size-code-closed')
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

test('stamps a new day and a thirty-minute pause when the host clock crosses them', async ({
  quirkyPage: page,
  claudeStub,
  electronApp
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  const clock = isolatedHostClock(electronApp)
  await page.setViewportSize({ width: 1280, height: 900 })
  const worktreeId = await useClaudeStub(page, claudeStub)
  const sessionId = await createChatOnHost(page, worktreeId)
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    // SC-3 at the isolated host clock: 23:59, then 00:19 the next day (a twenty-minute gap that
    // crosses midnight), then 00:50 (thirty-one minutes into the new day). The desktop stays
    // hidden while the phone sends, as in the unread-line test.
    const firstTurnAt = localClockAt(15, 23, 59)
    const targets = [firstTurnAt, firstTurnAt + 20 * 60_000, firstTurnAt + 51 * 60_000]
    try {
      for (let index = 0; index < targets.length; index += 1) {
        const at = targets[index]
        if (at === undefined) {
          throw new Error('A clock target went missing')
        }
        await clock.set(at)
        await sendViaPhone(phone, sessionId, `Clock check ${index + 1}`)
        await waitForStubReplies(phone, sessionId, index + 1)
      }
    } finally {
      await clock.restore()
    }

    const starts = persistedTurnStarts((await readTail(phone, sessionId)).items)
    expect(starts).toHaveLength(3)
    const [firstStart, secondStart, thirdStart] = starts
    if (firstStart === undefined || secondStart === undefined || thirdStart === undefined) {
      throw new Error('The journal does not hold the three clock turns')
    }
    // The isolated clock is frozen, so the host stamps each turn at its set time exactly.
    expect(starts).toEqual(targets)
    // Twenty minutes is under the gap, yet the new day stamps; thirty-one minutes stamps on
    // the gap alone. The two rules read differently in the stamp text itself.
    expect(secondStart - firstStart).toBe(20 * 60_000)
    expect(thirdStart - secondStart).toBe(31 * 60_000)
    expect(thirdStart - secondStart).toBeGreaterThan(NATIVE_CHAT_STAMP_GAP_MS)
    expect(nativeChatLocalDay(secondStart)).not.toBe(nativeChatLocalDay(firstStart))
    expect(nativeChatLocalDay(thirdStart)).toBe(nativeChatLocalDay(secondStart))

    const expected = await expectedJournalStamps(page, starts)
    expect(expected).toHaveLength(3)
    expect(expected[0]?.text).toContain('·')
    expect(expected[1]?.text).toContain('·')
    expect(expected[2]?.text).not.toContain('·')
    expect(expected[2]?.text).toMatch(/^\d{1,2}:\d{2}/)

    await (await chatTab(page, worktreeId, sessionId)).click()
    await expect.poll(() => chatStamps(chatView(page))).toEqual(expected)
    await captureChatScreenshot(page, testInfo, 'transcript-clock-stamps')

    // The stamps come from the persisted journal, so the restored clock and a reload
    // change nothing they say.
    await page.reload()
    await waitForSessionReady(page)
    await (await chatTab(page, worktreeId, sessionId)).click()
    await expect.poll(() => chatStamps(chatView(page))).toEqual(expected)
    await captureChatScreenshot(page, testInfo, 'transcript-clock-stamps-after-reload')
  } finally {
    await clock.restore()
    phone.dispose()
  }
})

function toolCallCommand(input: unknown): string {
  if (typeof input !== 'object' || input === null || !('command' in input)) {
    return ''
  }
  return typeof input.command === 'string' ? input.command : ''
}

test('shows the exact host-clock elapsed and step durations of a timed run', async ({
  quirkyPage: page,
  claudeStub,
  electronApp
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await page.setViewportSize({ width: 1280, height: 900 })
  const worktreeId = await useClaudeStub(page, claudeStub)
  await setWorkDetail(page, 'compact')
  const sessionId = await createChatOnHost(page, worktreeId)
  await (await chatTab(page, worktreeId, sessionId)).click()
  const chat = chatView(page)

  // SC-4 and SC-8: the stub holds each result until its gate file lands, and the isolated host
  // clock is frozen between sets, so the stamped intervals are the ones set here — 12s for the
  // short call, 60s for the long one, 72s for the run — before and after a reload.
  const clock = isolatedHostClock(electronApp)
  const gateDir = path.dirname(claudeStub.launchLog)
  const release = (gateFile: string) => writeFileSync(path.join(gateDir, gateFile), '')
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  const startedAtOf = async (command: string) => {
    for (const item of (await readTail(phone, sessionId)).items) {
      if (item.body.kind === 'tool-call' && toolCallCommand(item.body.input) === command) {
        return item.body.timing?.startedAt
      }
    }
    return undefined
  }
  const shortMs = 12_000
  const longMs = 60_000
  const runStart = localClockAt(15, 10, 0)
  let expectedRunText = ''
  let expectedStepTexts: (string | null)[] = []
  try {
    await clock.set(runStart)
    await sendChatPrompt(page, chat, 'Replay a timed work run')
    await expect.poll(() => startedAtOf('timed-short-call'), { timeout: 30_000 }).toBe(runStart)
    await clock.set(runStart + shortMs)
    release('timed-short-result')
    await expect
      .poll(() => startedAtOf('timed-long-call'), { timeout: 30_000 })
      .toBe(runStart + shortMs)
    await clock.set(runStart + shortMs + longMs)
    release('timed-long-result')
    await expect(chat.getByText('The timed calls finished.')).toBeVisible({ timeout: 30_000 })
    const steps: NativeChatWorkRunStep[] = []
    const intervals: number[] = []
    for (const item of (await readTail(phone, sessionId)).items) {
      if (item.body.kind !== 'tool-call') {
        continue
      }
      const command = toolCallCommand(item.body.input)
      if (command !== 'timed-short-call' && command !== 'timed-long-call') {
        continue
      }
      const timing = item.body.timing
      if (timing?.completedAt === undefined) {
        throw new Error(`The host stamped no completed interval for ${command}`)
      }
      intervals.push(timing.completedAt - timing.startedAt)
      steps.push({
        key: item.itemId,
        kind: 'tool',
        name: item.body.name,
        input: item.body.input,
        observedAt: item.observedAt,
        timing,
        outcome: 'completed'
      })
    }
    expect(steps).toHaveLength(2)
    const [shortInterval, longInterval] = intervals
    if (shortInterval === undefined || longInterval === undefined) {
      throw new Error('The journal holds fewer than the two timed calls')
    }
    expect([shortInterval, longInterval]).toEqual([shortMs, longMs])
    expectedStepTexts = steps.map((step) =>
      formatNativeChatStepDuration(nativeChatWorkRunStepDurationMs(step))
    )
    expect(expectedStepTexts).toEqual(['12s', '1m 0s'])
    const runText = formatNativeChatStepDuration(nativeChatWorkRunDurationMs(steps, undefined))
    if (runText === null) {
      throw new Error('The persisted intervals bound no run duration')
    }
    expect(runText).toBe('1m 12s')
    expectedRunText = `Worked for ${runText} · ran 2 commands`
  } finally {
    await clock.restore()
    phone.dispose()
  }
  const run = turnWith(chat, 'Replay a timed work run').locator('[data-work-run]')

  await expect(runToggle(run)).toContainText('Worked for 1m 12s · ran 2 commands')
  await captureChatScreenshot(page, testInfo, 'transcript-timed-run')
  await runToggle(run).click()
  await expect(runToggle(run)).toHaveAttribute('aria-expanded', 'true')
  const stepRows = run.locator('[data-run-step="tool"]')
  await expect(stepRows).toHaveCount(2)
  await expect(stepRows.nth(0)).toContainText('timed-short-call')
  await expect(stepRows.nth(0)).toContainText(expectedStepTexts[0] ?? '')
  await expect(stepRows.nth(1)).toContainText('timed-long-call')
  await expect(stepRows.nth(1)).toContainText(expectedStepTexts[1] ?? '')

  await page.reload()
  await waitForSessionReady(page)
  await (await chatTab(page, worktreeId, sessionId)).click()
  const reopenedRun = turnWith(chatView(page), 'Replay a timed work run').locator('[data-work-run]')
  await expect(runToggle(reopenedRun)).toContainText(expectedRunText)
  await runToggle(reopenedRun).click()
  const reopenedSteps = reopenedRun.locator('[data-run-step="tool"]')
  await expect(reopenedSteps.nth(0)).toContainText(expectedStepTexts[0] ?? '')
  await expect(reopenedSteps.nth(1)).toContainText(expectedStepTexts[1] ?? '')
  await captureChatScreenshot(page, testInfo, 'transcript-timed-run-after-reload')
})
