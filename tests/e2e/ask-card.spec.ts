import { randomUUID } from 'node:crypto'
import type { Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActivePaneHookDescriptor, waitForActiveTerminalManager } from './helpers/terminal'

type RuntimeRpcReply<T> = { ok: true; result: T } | { ok: false; error?: { message?: string } }

async function setupAskPane(page: Page): Promise<{ paneKey: string; worktreeId: string }> {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page, 30_000)
  return waitForActivePaneHookDescriptor(page)
}

async function openNeedsYou(page: Page): Promise<void> {
  const panel = page.locator('[data-needs-you-list]')
  if (!(await panel.isVisible())) {
    await page.locator('[data-rail-tool="needs-you"]').click()
  }
  await expect(panel).toBeVisible()
}

function askRow(page: Page, question: string) {
  return page.locator('[data-needs-you-row]').filter({
    has: page.getByRole('button', { name: question, exact: true })
  })
}

async function expandAsk(page: Page, question: string): Promise<void> {
  await askRow(page, question).getByRole('button', { name: question, exact: true }).click()
  await expect(askRow(page, question).getByRole('textbox', { name: question })).toBeVisible()
}

type RegisterAskOutcome = { askId: string } | { error: string; retryable: boolean }

/** Registers a real ask on the pane over the same RPC the CLI uses. The contextBridge API is
 * deep-frozen, so nothing here can be intercepted from the page; the card, the answer, and the
 * draft all have to travel the production path and be observed where the registry reports them.
 * Attribution needs main to have bound the pane to its live PTY, which can trail the renderer's
 * own layout on a slow host, so an `unavailable` answer is retried until the deadline. */
async function registerAsk(
  page: Page,
  args: { paneKey: string; worktreeId: string; questionId: string; question: string }
): Promise<string> {
  const requestId = `e2e-ask-${randomUUID()}`
  const deadline = Date.now() + 15_000
  let outcome: RegisterAskOutcome
  do {
    outcome = await page.evaluate(
      async ({
        paneKey,
        worktreeId,
        questionId,
        question,
        requestId
      }): Promise<RegisterAskOutcome> => {
        const call = (method: string, params: unknown) =>
          window.api.runtime.call({ method, params })
        const active = (await call('terminal.resolveActive', {})) as RuntimeRpcReply<{
          handle: string | null
        }>
        const terminalHandle = active.ok ? (active.result.handle ?? undefined) : undefined
        const response = (await call('ask.register', {
          spec: { questions: [{ id: questionId, type: 'text', question }] },
          requestId,
          paneKey,
          ...(terminalHandle ? { terminalHandle } : {}),
          worktreeId,
          cwd: '/'
        })) as RuntimeRpcReply<{ askId?: string; status?: string; reason?: string }>
        if (!response.ok) {
          return {
            error: `ask.register failed: ${response.error?.message ?? 'unknown error'}`,
            retryable: false
          }
        }
        if (response.result.askId) {
          return { askId: response.result.askId }
        }
        const terminals = await call('terminal.list', {})
        return {
          error:
            `ask.register registered nothing: ${JSON.stringify(response.result)}; ` +
            `paneKey=${paneKey}; resolveActive=${JSON.stringify(active)}; ` +
            `terminal.list=${JSON.stringify(terminals).slice(0, 2000)}`,
          retryable: true
        }
      },
      { ...args, requestId }
    )
    if ('askId' in outcome) {
      return outcome.askId
    }
    if (!outcome.retryable) {
      break
    }
    await page.waitForTimeout(250)
  } while (Date.now() < deadline)
  throw new Error(outcome.error)
}

async function cancelAsk(page: Page, askId: string): Promise<void> {
  await page.evaluate(
    (id) => window.api.runtime.call({ method: 'ask.cancel', params: { askId: id } }),
    askId
  )
}

/** The card the asks slice currently holds for `askId`, as the registry's events shaped it. */
async function readAskCard(
  page: Page,
  args: { paneKey: string; askId: string }
): Promise<{ status: string; result?: unknown } | null> {
  return page.evaluate(({ paneKey, askId }) => {
    const cards = window.__store?.getState().pendingAsksByPaneKey[paneKey] ?? []
    const card = cards.find((candidate) => candidate.askId === askId)
    return card ? { status: card.status, result: card.result } : null
  }, args)
}

/** The draft the registry has durably recorded for one question, read back over `ask.snapshot`. */
async function readPersistedDraft(
  page: Page,
  args: { askId: string; questionId: string }
): Promise<string | undefined> {
  return page.evaluate(async ({ askId, questionId }) => {
    const response = (await window.api.runtime.call({
      method: 'ask.snapshot',
      params: {}
    })) as RuntimeRpcReply<{
      asks: { askId: string; partial?: Record<string, { draft?: string }> }[]
    }>
    if (!response.ok) {
      return undefined
    }
    return response.result.asks.find((ask) => ask.askId === askId)?.partial?.[questionId]?.draft
  }, args)
}

/** Renderer-remount seam: clears the slice back to its pre-hydration shape, then replays the real
 * `hydrateAsks()` against the registry's live `ask.snapshot`. */
async function replayAskHydration(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__store?.setState({ pendingAsksByPaneKey: {}, askWatermark: null, _askEventBuffer: [] })
  })
  await page.evaluate(() => window.__store?.getState().hydrateAsks())
}

test.describe('Ask card', () => {
  test('answering resolves the blocked wait and collapses the card', async ({ quirkyPage }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const questionId = 'q1'
    const question = 'What should the release notes say?'
    const answerText = 'Fixed the release build pipeline.'

    const askId = await registerAsk(quirkyPage, { paneKey, worktreeId, questionId, question })
    await openNeedsYou(quirkyPage)
    await expandAsk(quirkyPage, question)
    const row = askRow(quirkyPage, question)
    await row.getByRole('textbox', { name: question }).fill(answerText)
    await row.getByRole('button', { name: 'Submit' }).click()

    // The registry commits the answer and pushes the terminal event back over ask:set, so the
    // card's own result is the proof that Submit reached ask.answer with exactly what was typed.
    await expect
      .poll(async () => (await readAskCard(quirkyPage, { paneKey, askId }))?.result ?? null, {
        timeout: 10_000,
        message: 'submit did not resolve the ask through ask.answer'
      })
      .toMatchObject({
        answers: { [questionId]: { value: answerText, source: 'input' } },
        skipped: []
      })

    await expect(row).toHaveCount(0, { timeout: 10_000 })
  })

  test('restores a pending ask with its partial draft intact after a renderer remount', async ({
    quirkyPage
  }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const questionId = 'q1'
    const question = 'Which branch should this ship from?'
    const draftText = 'release/1.4 pending one more fix'

    const askId = await registerAsk(quirkyPage, { paneKey, worktreeId, questionId, question })
    await openNeedsYou(quirkyPage)
    await expandAsk(quirkyPage, question)
    const row = askRow(quirkyPage, question)
    const field = row.getByRole('textbox', { name: question })
    await field.fill(draftText)
    // The draft must be on disk before simulating the renderer remount.
    await expect
      .poll(() => readPersistedDraft(quirkyPage, { askId, questionId }), {
        timeout: 10_000,
        message: 'the draft never reached ask.updatePartial'
      })
      .toBe(draftText)

    await row.getByRole('button', { name: 'Collapse', exact: true }).click()
    await replayAskHydration(quirkyPage)
    await expandAsk(quirkyPage, question)

    // The regression this guards: a card that merely exists post-restart is not enough — the
    // hydrated draft must reach the field, or the user's in-progress answer is silently lost.
    await expect(field).toBeVisible({ timeout: 10_000 })
    await expect(field).toHaveValue(draftText)

    await cancelAsk(quirkyPage, askId)
  })

  test('clears a resolved card and surfaces the next queued ask on its own', async ({
    quirkyPage
  }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const first = 'Should the old stack be retired?'
    const second = 'Which region goes first?'

    const firstAskId = await registerAsk(quirkyPage, {
      paneKey,
      worktreeId,
      questionId: 'q1',
      question: first
    })
    const secondAskId = await registerAsk(quirkyPage, {
      paneKey,
      worktreeId,
      questionId: 'q2',
      question: second
    })

    await openNeedsYou(quirkyPage)
    await expect(askRow(quirkyPage, first)).toBeVisible({ timeout: 10_000 })
    await expect(askRow(quirkyPage, second)).toHaveCount(0)

    await cancelAsk(quirkyPage, firstAskId)

    // The regression this guards: the promoted ask used to carry its old register seq, which the
    // renderer's watermark dropped, so the second card never appeared.
    await expect(askRow(quirkyPage, second)).toBeVisible({ timeout: 15_000 })
    await expect(askRow(quirkyPage, first)).toHaveCount(0)

    await cancelAsk(quirkyPage, secondAskId)
  })

  test('shows an ask on a background terminal tab without changing tabs', async ({
    quirkyPage
  }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const question = 'Which tab owns this question?'
    const askId = await registerAsk(quirkyPage, { paneKey, worktreeId, questionId: 'q1', question })
    const originalTab = await quirkyPage.evaluate(() => window.__store!.getState().activeTabId)

    const backgroundTab = await quirkyPage.evaluate((id) => {
      const state = window.__store!.getState()
      const tab = state.createTab(id, undefined, undefined, { activate: true })
      state.setActiveTab(tab.id)
      state.setActiveTabType('terminal', id)
      return tab.id
    }, worktreeId)
    await openNeedsYou(quirkyPage)
    await expandAsk(quirkyPage, question)
    expect(backgroundTab).not.toBe(originalTab)
    expect(await quirkyPage.evaluate(() => window.__store!.getState().activeTabId)).toBe(
      backgroundTab
    )
    await cancelAsk(quirkyPage, askId)
  })
})
