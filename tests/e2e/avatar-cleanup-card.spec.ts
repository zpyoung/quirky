import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActivePaneHookDescriptor, waitForActiveTerminalManager } from './helpers/terminal'
import { registerAsk } from './helpers/register-ask'
import { holdForYou } from '../../src/main/avatar/avatar-floor-hold'
import type { AskEnvelope } from '../../src/shared/fork-ask-question-tool/ask-answer-envelope'
import { avatarWorktreeBatchDisplay } from '../../src/shared/avatar/avatar-worktree-batch-display'
import { avatarWorktreeRemovalBlocker } from '../../src/shared/avatar/avatar-worktree-removal'
import {
  CLEANUP_CANDIDATES,
  CLEANUP_REPO,
  CLEANUP_REQUEST,
  CLEANUP_SUMMARY
} from '../fixtures/avatar-cleanup-round22'

test('the 23-worktree cleanup keeps its safety and all eight kept reasons in Needs you', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page)
  const { paneKey } = await waitForActivePaneHookDescriptor(page)
  let askId = ''
  let finish: ((envelope: AskEnvelope) => void) | undefined
  // ask.register rejects hyphenated names containing "token"; holdForYou bypasses that RPC check.
  const e2eCandidates = CLEANUP_CANDIDATES.map((candidate) =>
    candidate.displayName === 'feat-token-refresh'
      ? { ...candidate, displayName: 'feat-grant-refresh', branch: 'feat-grant-refresh' }
      : candidate
  )
  const display = avatarWorktreeBatchDisplay(
    'local',
    e2eCandidates,
    e2eCandidates.slice(0, 23),
    e2eCandidates.slice(23).map((candidate) => ({
      worktree: candidate.worktreeId,
      reason: avatarWorktreeRemovalBlocker(candidate) ?? undefined
    }))
  )
  const holding = holdForYou(
    {
      register: async (spec, _origin, options) => {
        const question = spec.questions[0]
        if (!question) {
          throw new Error('Cleanup did not produce a confirmation')
        }
        askId = await registerAsk(page, {
          paneKey,
          worktreeId,
          questionId: question.id,
          question: question.question,
          questionType: 'confirm',
          requestId: options.requestId
        })
        return { askId }
      },
      waitChunk: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
      cancel: () => ({ committed: false })
    },
    {
      sessionId: 'cleanup-round22',
      reasons: ['destructive', 'irreversible'],
      summary: CLEANUP_SUMMARY,
      commands: [],
      prompts: [],
      originalText: CLEANUP_REQUEST,
      worktreeId,
      verified: { display }
    }
  )
  try {
    await expect.poll(() => askId).not.toBe('')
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
    await expect(context).not.toContainText(CLEANUP_REPO)
    await expect(row.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(
        (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
        theme
      )
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
      await context.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      const cdp = await page.context().newCDPSession(page)
      try {
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
        const screenshot = testInfo.outputPath(
          'appearance-screenshots',
          `cleanup-needs-you-${theme}.png`
        )
        await mkdir(path.dirname(screenshot), { recursive: true })
        await writeFile(screenshot, Buffer.from(data, 'base64'))
      } finally {
        await cdp.detach()
      }
      await row.getByRole('button', { name: 'Approve', exact: true }).scrollIntoViewIfNeeded()
      const tail = await page.context().newCDPSession(page)
      try {
        const { data } = await tail.send('Page.captureScreenshot', { format: 'png' })
        const screenshot = testInfo.outputPath(
          'appearance-screenshots',
          `cleanup-needs-you-names-${theme}.png`
        )
        await writeFile(screenshot, Buffer.from(data, 'base64'))
      } finally {
        await tail.detach()
      }
    }
  } finally {
    if (askId) {
      await page.evaluate(
        (askId) => window.api.runtime.call({ method: 'ask.cancel', params: { askId } }),
        askId
      )
      finish?.({ status: 'declined', askId, answers: {}, skipped: [], summary: '' })
      await holding
    }
  }
})
