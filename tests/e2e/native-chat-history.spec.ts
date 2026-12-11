import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {} from '../../src/renderer/src/env'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../src/renderer/src/components/native-chat/native-chat-pagination'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, SUPPORTED, test } from './helpers/structured-claude-stub'

async function openTab(page: Page, worktreeId: string, sessionId: string): Promise<void> {
  const findTab = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find(({ entityId }) => entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(findTab, { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await findTab()}"]`).click()
}

async function sendPrompt(chat: Locator, prompt: string, reply: string): Promise<void> {
  await chatComposer(chat).fill(prompt)
  await chatSendButton(chat).click()
  await expect(chat.getByText(reply, { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
}

type Invocation = readonly [description: string, output: string, verdict: 'Done' | 'Failed']

const earlier = [
  'Earlier invocation',
  'Earlier result completed last.',
  'Done'
] satisfies Invocation
const first = [
  'First retained invocation',
  'First retained result completed.',
  'Done'
] satisfies Invocation
const second = [
  'Second retained invocation',
  'Second retained result failed.',
  'Failed'
] satisfies Invocation

async function openDetails(details: Locator): Promise<void> {
  if ((await details.getAttribute('open')) === null) {
    await details.locator(':scope > summary').click()
  }
}

async function expectInvocations(
  activity: Locator,
  expected: readonly Invocation[]
): Promise<void> {
  await openDetails(activity)
  const rows = activity.locator(':scope > ul > li')
  await expect(rows).toHaveCount(expected.length)
  for (const [index, [description, output, verdict]] of expected.entries()) {
    const call = rows.nth(index).locator(':scope > details')
    const summary = call.locator(':scope > summary')
    await expect(summary.getByText('Bash printf history-fixture', { exact: true })).toBeVisible()
    await expect(summary.getByRole('img', { name: verdict, exact: true })).toBeVisible()
    await openDetails(call)
    const detail = call.locator('pre')
    await expect(detail).toBeVisible()
    await expect(detail).toContainText(description)
    await expect(detail).toContainText(output)
    for (const [, otherOutput] of [earlier, first, second]) {
      if (otherOutput !== output) {
        await expect(detail).not.toContainText(otherOutput)
      }
    }
  }
  await activity.scrollIntoViewIfNeeded()
  await expect(activity).toBeInViewport({ ratio: 1 })
}

async function readAnchor(scroller: Locator, retainedId?: string) {
  return scroller.evaluate(async (element, id) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    await promise
    const viewport = element.getBoundingClientRect()
    for (const row of element.querySelectorAll('[data-chat-reply-item]')) {
      const itemId = row.getAttribute('data-chat-reply-item')
      const { top, bottom } = row.getBoundingClientRect()
      const fullyVisible = top >= viewport.top && bottom <= viewport.bottom && bottom > top
      if (itemId && (id ? itemId === id : fullyVisible)) {
        return {
          id: itemId,
          text: row.querySelector('p')?.textContent,
          offset: top - viewport.top,
          fullyVisible,
          scrollTop: element.scrollTop
        }
      }
    }
    throw new Error(
      id ? `Retained transcript row ${id} disappeared.` : 'No visible transcript row.'
    )
  }, retainedId)
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath('appearance-screenshots', `${name}.png`)
  await mkdir(dirname(path), { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(path, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

test.skip(!SUPPORTED, 'the Claude stub wrapper requires a POSIX shell')

test('prepends older Native Chat history without moving the visible row or reassigning identical calls', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    (override) =>
      window.__store?.getState().updateSettings({
        defaultTuiAgent: 'claude',
        agentCmdOverrides: { claude: override }
      }),
    buildFakeAgentCommandOverride(claudeStub.command)
  )
  const sessionId = await createChatOnHost(page, worktreeId)
  const siblingId = await createChatOnHost(page, worktreeId)
  const chat = chatView(page).filter({ visible: true })
  const tail = 'Fixture history tail.'
  const siblingPrompt = 'A different scratch chat'
  await openTab(page, worktreeId, siblingId)
  await sendPrompt(chat, siblingPrompt, 'Stub reply.')
  await openTab(page, worktreeId, sessionId)
  await sendPrompt(chat, `Fixture history rows: ${NATIVE_CHAT_INITIAL_LIMIT + 20}`, tail)

  await page.reload()
  await waitForSessionReady(page)
  await openTab(page, worktreeId, sessionId)
  await expect(chat.getByText(tail, { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByText(siblingPrompt, { exact: true })).toHaveCount(0)
  const activity = chat.locator('details[aria-label="Tool activity"]')
  await expect(activity).toHaveCount(1)
  await expectInvocations(activity, [first, second])

  const scroller = chat.locator('[data-native-chat-scroll]')
  const older = chat.getByRole('button', { name: 'Load older messages', exact: true })
  const firstLine = chat.getByText('Fixture history line 1.', { exact: true })
  await older.scrollIntoViewIfNeeded()
  await expect(older).toBeInViewport({ ratio: 1 })
  await expect(firstLine).toHaveCount(0)
  const before = await readAnchor(scroller)
  expect(before.text).toMatch(/^Fixture history line \d+\.$/)
  await capture(page, testInfo, 'native-chat-history-before')

  await older.click()
  await expect(firstLine).toHaveCount(1)
  await expect(older).toHaveCount(0)
  const after = await readAnchor(scroller, before.id)
  expect(after.text).toBe(before.text)
  expect(after.fullyVisible).toBe(true)
  expect(Math.abs(after.offset - before.offset)).toBeLessThanOrEqual(1)
  expect(after.scrollTop).toBeGreaterThan(before.scrollTop)
  console.log(`Native Chat anchor: ${JSON.stringify({ before, after })}`)
  await capture(page, testInfo, 'native-chat-history-after')

  await expect(activity).toHaveCount(2)
  await expectInvocations(activity.first(), [earlier])
  await capture(page, testInfo, 'native-chat-history-earlier-result')
  await expectInvocations(activity.last(), [first, second])
  await capture(page, testInfo, 'native-chat-history-retained-results')

  await openTab(page, worktreeId, siblingId)
  await expect(chat.getByText(siblingPrompt, { exact: true })).toBeVisible()
  await expect(chat.getByText('Stub reply.', { exact: true })).toBeVisible()
  await expect(firstLine).toHaveCount(0)
  await expect(chat.getByText(tail, { exact: true })).toHaveCount(0)
  await expect(activity).toHaveCount(0)
  await expect(older).toHaveCount(0)
  await capture(page, testInfo, 'native-chat-history-other-chat')
  await openTab(page, worktreeId, sessionId)
  await expect(firstLine).toHaveCount(1)
  await expect(chat.getByText(siblingPrompt, { exact: true })).toHaveCount(0)
})
