import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import type { AskQuestion } from '../../src/shared/fork-ask-question-tool/ask-question-schema'
import { test, expect } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActivePaneHookDescriptor, waitForActiveTerminalManager } from './helpers/terminal'

const execFileAsync = promisify(execFile)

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
  args: { paneKey: string; worktreeId: string } & (
    | { questionId: string; question: string }
    | { questions: AskQuestion[] }
  )
): Promise<string> {
  const requestId = `e2e-ask-${randomUUID()}`
  const deadline = Date.now() + 15_000
  let outcome: RegisterAskOutcome
  const { paneKey, worktreeId } = args
  const questions: AskQuestion[] =
    'questions' in args
      ? args.questions
      : [{ id: args.questionId, type: 'text', question: args.question }]
  do {
    outcome = await page.evaluate(
      async ({ paneKey, worktreeId, questions, requestId }): Promise<RegisterAskOutcome> => {
        const call = (method: string, params: unknown) =>
          window.api.runtime.call({ method, params })
        const active = (await call('terminal.resolveActive', {})) as RuntimeRpcReply<{
          handle: string | null
        }>
        const terminalHandle = active.ok ? (active.result.handle ?? undefined) : undefined
        const response = (await call('ask.register', {
          spec: { questions },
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
      { paneKey, worktreeId, questions, requestId }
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

async function captureAskEvidence(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const path = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

const NOTES = 'What should the synthetic release notes say?'
const COUNT = 'How many jobs should the fixture run?'
const PREVIEW = 'Include a preview?'
const CHANNEL = 'Which synthetic channel?'
const MULTIPLE_QUESTIONS: AskQuestion[] = [
  { id: 'notes', type: 'text', question: NOTES },
  { id: 'jobs', type: 'number', question: COUNT, integer: true, min: 1, max: 9 },
  { id: 'preview', type: 'confirm', question: PREVIEW },
  { id: 'channel', type: 'select', question: CHANNEL, options: [{ value: 'team', label: 'Team' }] }
]

for (const deliberateSkip of [false, true]) {
  test(
    deliberateSkip
      ? 'Needs You sends only the explicitly confirmed skip to the owner CLI'
      : 'Needs You keeps a four-question ask open until all four answers are entered',
    async ({ electronApp, quirkyPage: page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 1200 })
      const origin = await setupAskPane(page)
      const askId = await registerAsk(page, { ...origin, questions: MULTIPLE_QUESTIONS })
      const { home, profile } = await electronApp.evaluate(({ app }) => ({
        home: app.getPath('home'),
        profile: app.getPath('userData')
      }))

      await openNeedsYou(page)
      const title = `${NOTES} (+3 more)`
      const row = askRow(page, title)
      const expand = row.getByRole('button', { name: title, exact: true })
      const notes = row.getByRole('textbox', { name: NOTES, exact: true })
      const count = row.getByRole('spinbutton', { name: COUNT, exact: true })
      const submit = row.getByRole('button', { name: 'Submit', exact: true })
      const review = page.getByRole('dialog', { name: 'Submit with unanswered questions?' })
      const value = 'Keep the synthetic release small.'

      await expand.click()
      await notes.fill(value)
      if (!deliberateSkip) {
        await submit.press('Enter')
        await expect(review.getByRole('listitem')).toHaveText([COUNT, PREVIEW, CHANNEL])
        await expect(review.getByRole('button', { name: 'Keep editing' })).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(review).toHaveCount(0)
        await expect(submit).toBeFocused()
        await count.fill('10')
        await submit.click()
        await expect(row.getByRole('alert')).toHaveText('Enter a number of at most 9.')
        await expect(review).toHaveCount(0)
        await count.fill('3')
      }

      await expect.poll(() => readPersistedDraft(page, { askId, questionId: 'notes' })).toBe(value)
      if (!deliberateSkip) {
        await expect.poll(() => readPersistedDraft(page, { askId, questionId: 'jobs' })).toBe('3')
      }
      await row.getByRole('button', { name: 'Collapse', exact: true }).click()
      await expand.click()
      await expect(notes).toHaveValue(value)
      await expect(count).toHaveValue(deliberateSkip ? '' : '3')
      const no = row.getByRole('group', { name: PREVIEW }).getByRole('button', { name: 'No' })
      const team = row.getByRole('button', { name: 'Team', exact: true })
      await no.click()
      await team.press('Space')
      await expect(no).toHaveAttribute('aria-pressed', 'true')
      await expect(team).toHaveAttribute('aria-pressed', 'true')

      if (deliberateSkip) {
        await submit.click()
        await expect(review.getByRole('listitem')).toHaveText([COUNT])
        await expect(review).toHaveCSS('opacity', '1')
        await captureAskEvidence(page, testInfo, 'ask-four-questions-skip-review')
        await review.getByRole('button', { name: 'Submit and skip' }).click()
      } else {
        await expect(notes).toBeInViewport()
        await expect(submit).toBeInViewport()
        await expect
          .poll(() =>
            no.evaluate((element) =>
              element.getAnimations().some((a) => a.pending || a.playState === 'running')
            )
          )
          .toBe(false)
        await captureAskEvidence(page, testInfo, 'ask-four-questions-filled')
        await submit.click()
      }
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          join(process.cwd(), 'out', 'cli', 'index.js'),
          'ask',
          'wait',
          '--id',
          askId,
          '--chunk-ms',
          '5000'
        ],
        { env: { HOME: home, QUIRKY_USER_DATA_PATH: profile }, timeout: 15_000 }
      )
      const receipt: unknown = JSON.parse(stdout)
      expect(receipt).toEqual(
        expect.objectContaining({
          askId,
          status: deliberateSkip ? 'partial' : 'answered',
          answers: {
            notes: { value, source: 'input' },
            ...(deliberateSkip ? {} : { jobs: { value: 3, source: 'input' } }),
            preview: { value: false, source: 'input' },
            channel: { value: 'team', label: 'Team', source: 'option' }
          },
          skipped: deliberateSkip ? ['jobs'] : []
        })
      )
      console.log(`Owner CLI: ${JSON.stringify(receipt)}`)
      await expect(row).toHaveCount(0)
    }
  )
}
