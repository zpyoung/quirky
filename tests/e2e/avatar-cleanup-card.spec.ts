import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { holdForYou } from '../../src/main/avatar/avatar-floor-hold'
import { AskDb } from '../../src/main/fork-ask-question-tool/ask-db'
import { AskRegistry } from '../../src/main/fork-ask-question-tool/ask-registry'
import { setNeedsYouLedger } from '../../src/main/needs-you/needs-you-ledger'
import { trackApprovalAsks } from '../../src/main/needs-you/sources/approval'
import { sourceTestLedger } from '../../src/main/needs-you/sources/source-test-ledger.test-fixture'
import type { NeedsYouItem } from '../../src/shared/needs-you/needs-you-types'
import { avatarWorktreeBatchDisplay } from '../../src/shared/avatar/avatar-worktree-batch-display'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../src/shared/avatar/avatar-agent-contract'
import { avatarWorktreeRemovalBlocker } from '../../src/shared/avatar/avatar-worktree-removal'
import {
  CLEANUP_CANDIDATES,
  CLEANUP_REPO,
  CLEANUP_REQUEST,
  CLEANUP_SUMMARY
} from '../../src/shared/avatar/avatar-cleanup-round22.test-fixture'

test('the 23-worktree cleanup keeps its safety and all eight kept reasons in Needs you', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const display = avatarWorktreeBatchDisplay(
    'local',
    CLEANUP_CANDIDATES,
    CLEANUP_CANDIDATES.slice(0, 23),
    CLEANUP_CANDIDATES.slice(23).map((candidate) => ({
      worktree: candidate.worktreeId,
      reason: avatarWorktreeRemovalBlocker(candidate) ?? undefined
    }))
  )
  // ask.register refuses avatar-floor- request IDs from a page, so the row is built here by the
  // real floor hold, registry, approval source and ledger, then handed to the panel's store.
  const db = new AskDb(':memory:')
  const registry = new AskRegistry(db)
  const host = sourceTestLedger()
  setNeedsYouLedger(host.ledger)
  const stopTracking = trackApprovalAsks(registry, (askId) => db.getAsk(askId)?.request_id ?? null)
  const holding = holdForYou(registry, {
    sessionId: 'cleanup-round22',
    reasons: ['destructive', 'irreversible'],
    summary: CLEANUP_SUMMARY,
    commands: [],
    prompts: [],
    originalText: CLEANUP_REQUEST,
    worktreeId,
    verified: { display }
  })
  try {
    await expect.poll(() => host.ledger.snapshot().length).toBe(1)
    const [item] = host.ledger.snapshot()
    if (!item) {
      throw new Error('The cleanup hold did not reach Needs you')
    }
    expect(item.context).not.toContain(AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE)
    await pinNeedsYouItem(page, item)
    await page.locator('[data-rail-tool="needs-you"]').click()
    const row = page
      .getByTestId('needs-you-panel')
      .locator('[data-needs-you-row]')
      .filter({ hasText: CLEANUP_SUMMARY })
    await row
      .getByRole('button', { name: `The avatar wants to: ${CLEANUP_SUMMARY}`, exact: true })
      .click()
    const context = row.locator('p.whitespace-pre-wrap')
    await expect(context).toContainText(display.join('\n'))
    await expect(context).toContainText(
      '- workday-runewright / workday-runewright (/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-runewright/wrk17-sim/base)'
    )
    await expect(context).toContainText('- workday-runewright / feat-token-refresh')
    await expect(context).not.toContainText(CLEANUP_REPO)
    await expect(context).not.toContainText(AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE)
    await expect(row.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(
        (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
        theme
      )
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
      await context.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      await captureScreenshot(
        page,
        testInfo.outputPath('appearance-screenshots', `cleanup-needs-you-${theme}.png`)
      )
      await row.getByRole('button', { name: 'Approve', exact: true }).scrollIntoViewIfNeeded()
      await captureScreenshot(
        page,
        testInfo.outputPath('appearance-screenshots', `cleanup-needs-you-names-${theme}.png`)
      )
    }
  } finally {
    await page.evaluate(() => {
      const stop = window.__e2eCleanupPin
      window.__e2eCleanupPin = undefined
      stop?.()
    })
    const [pending] = db.listPending()
    if (pending) {
      registry.cancel(pending.ask_id, 'user')
    }
    await holding
    stopTracking()
    setNeedsYouLedger(null)
    host.dispose()
    db.close()
  }
})

declare global {
  // eslint-disable-next-line no-var -- renderer-side unsubscribe for this spec's pinned item
  var __e2eCleanupPin: (() => void) | undefined
}

/** Keeps the host-built item in this app's own Needs you list, even when its stream rewrites the list. */
async function pinNeedsYouItem(page: Page, item: NeedsYouItem): Promise<void> {
  await page.evaluate((item) => {
    const store = window.__store
    if (!store) {
      throw new Error('The test store is not exposed')
    }
    const pin = (): void => {
      const local = store.getState().needsYouHosts.local
      if (!local || local.mode !== 'ledger') {
        return
      }
      if (local.items.some((existing) => existing.id === item.id)) {
        return
      }
      store.getState().setNeedsYouHost({ ...local, items: [...local.items, item] })
    }
    pin()
    window.__e2eCleanupPin = store.subscribe(pin)
  }, item)
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          window.__store?.getState().needsYouHosts.local?.mode === 'ledger' &&
          window.__store
            .getState()
            .needsYouHosts.local.items.some((existing) => existing.id === id),
        item.id
      )
    )
    .toBe(true)
}

async function captureScreenshot(page: Page, file: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}
