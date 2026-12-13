import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { test } from './helpers/structured-claude-stub'
import { expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const LEAD = 'Triage Lead'
const REVIEWER = 'Fix Reviewer'

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

async function call(page: Page, method: string, params: object): Promise<unknown> {
  return page.evaluate(
    async ({ method, params }) => {
      const result = await window.api.runtime.call({ method, params })
      if (!result.ok) {
        throw new Error(result.error.message)
      }
      return result.result
    },
    { method, params }
  )
}

/** Reads `record.<outer>.<inner>` as a string from an RPC result, failing loudly otherwise. */
function idOf(result: unknown, outer: string, inner: string): string {
  const nested: unknown =
    typeof result === 'object' && result !== null ? Reflect.get(result, outer) : undefined
  const id: unknown =
    typeof nested === 'object' && nested !== null ? Reflect.get(nested, inner) : undefined
  if (typeof id !== 'string') {
    throw new Error(`expected ${outer}.${inner} in the result`)
  }
  return id
}

test('bot settings show an assignment tree with its blockers and cancel it as a whole', async ({
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await expect(quirkyPage.getByTestId('bots-section')).toBeVisible({ timeout: 30_000 })
  // paused, so the fixture bots never start a model turn; their wakes wait as deliveries
  await call(quirkyPage, 'bots.setAllPaused', { paused: true })
  const leadId = idOf(
    await call(quirkyPage, 'bots.create', {
      name: LEAD,
      instructions: 'Coordinate bug triage.',
      channels: ['home']
    }),
    'bot',
    'id'
  )
  const reviewerId = idOf(
    await call(quirkyPage, 'bots.create', {
      name: REVIEWER,
      instructions: 'Review fixes independently.',
      channels: ['home']
    }),
    'bot',
    'id'
  )
  const rootId = idOf(
    await call(quirkyPage, 'bots.assign', {
      botId: leadId,
      requestId: 'e2e-root-assignment',
      title: 'Fix the login loop',
      acceptance: ['Reproduced', 'Independently reviewed'],
      budgetRef: 'usd-micros:2000000'
    }),
    'assignment',
    'assignmentId'
  )
  await call(quirkyPage, 'bots.assign', {
    botId: reviewerId,
    requestId: 'e2e-review-assignment',
    parentAssignmentId: rootId,
    title: 'Review the fix',
    acceptance: ['Judged at the head commit']
  })
  // a resend of the same request opens nothing new
  await call(quirkyPage, 'bots.assign', {
    botId: leadId,
    requestId: 'e2e-root-assignment',
    title: 'Fix the login loop',
    acceptance: ['Reproduced', 'Independently reviewed'],
    budgetRef: 'usd-micros:2000000'
  })

  await quirkyPage.getByTestId('bot-row').filter({ hasText: LEAD }).click()
  await quirkyPage.getByRole('button', { name: 'Bot settings' }).click()
  const section = quirkyPage.getByTestId('bot-settings-assignments')
  await section.scrollIntoViewIfNeeded()
  await expect(section).toBeVisible({ timeout: 15_000 })
  const rows = section.getByTestId('bot-assignment')
  await expect(rows).toHaveCount(2, { timeout: 15_000 })
  await expect(rows.nth(0)).toHaveAttribute('data-depth', '0')
  await expect(rows.nth(0)).toContainText('Fix the login loop')
  await expect(rows.nth(0)).toContainText('budget usd-micros:2000000')
  await expect(rows.nth(0).getByTestId('bot-assignment-status')).toContainText(
    'waiting for a result'
  )
  await expect(rows.nth(0).getByTestId('bot-assignment-status')).toContainText(
    'children still open'
  )
  await expect(rows.nth(1)).toHaveAttribute('data-depth', '1')
  await expect(rows.nth(1)).toContainText('Review the fix')
  await capture(quirkyPage, testInfo, 'bot-assignments-tree')

  await rows.nth(0).getByRole('button', { name: 'Cancel' }).click()
  await expect(
    section.locator('[data-testid="bot-assignment"][data-state="canceled"]')
  ).toHaveCount(2, { timeout: 15_000 })
  await expect(rows.nth(1)).toContainText('Canceled')
  await expect(section.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
  await capture(quirkyPage, testInfo, 'bot-assignments-canceled')
})
