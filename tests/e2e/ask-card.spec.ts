import { registerAsk } from './helpers/register-ask'
import { RuntimeClient } from '../../src/cli/runtime-client'
import type { RuntimeTerminalListResult } from '../../src/shared/runtime-types'
import type { Locator, Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  waitForActivePaneHookDescriptor,
  waitForActivePanePtyId,
  waitForActiveTerminalManager
} from './helpers/terminal'

type RuntimeRpcReply<T> = { ok: true; result: T } | { ok: false; error?: { message?: string } }

async function setupAskPane(page: Page): Promise<{ paneKey: string; worktreeId: string }> {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page, 30_000)
  await waitForActivePanePtyId(page)
  const pane = await waitForActivePaneHookDescriptor(page)
  await expect
    .poll(() =>
      page.evaluate(async (paneKey) => {
        const resolved = await window.api.runtime.call({
          method: 'terminal.resolvePane',
          params: { paneKey }
        })
        return resolved.ok
      }, pane.paneKey)
    )
    .toBe(true)
  return pane
}

/** The user's own right-sidebar route, which an ask must never move. */
async function readSidebarRoute(page: Page): Promise<string> {
  return page.evaluate(() => String(window.__store?.getState().rightSidebarTab))
}

function askRow(page: Page, question: string): Locator {
  return page.locator('[data-needs-you-row]').filter({ hasText: question })
}

async function openNeedsYou(page: Page): Promise<void> {
  await page
    .getByRole('button', { name: /needs? you$/ })
    .and(page.locator('[data-count]'))
    .click()
}

/** Expands the ask's row, which is where its full card lives. */
async function openAskCard(page: Page, question: string): Promise<Locator> {
  await openNeedsYou(page)
  await askRow(page, question).getByRole('button', { name: question, exact: true }).click()
  const field = page.getByRole('textbox', { name: question })
  await expect(field).toBeVisible({ timeout: 10_000 })
  return field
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
  test('names the conversation behind a question instead of an ask code', async ({
    quirkyPage
  }, testInfo) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const name = 'Digest coordinator'
    const question = 'The digest changes are ready. How should they be merged?'
    await quirkyPage.evaluate(
      async ({ title, paneKey }) => {
        const resolved = await window.api.runtime.call({
          method: 'terminal.resolvePane',
          params: { paneKey }
        })
        if (
          !resolved.ok ||
          typeof resolved.result !== 'object' ||
          resolved.result === null ||
          !('terminal' in resolved.result)
        ) {
          throw new Error('Could not resolve the asking pane')
        }
        const terminal = resolved.result.terminal
        if (
          typeof terminal !== 'object' ||
          terminal === null ||
          !('handle' in terminal) ||
          typeof terminal.handle !== 'string'
        ) {
          throw new Error('No terminal to name for the asking pane')
        }
        const renamed = await window.api.runtime.call({
          method: 'terminal.rename',
          params: { terminal: terminal.handle, title }
        })
        if (!renamed.ok) {
          throw new Error('Could not name the asking terminal')
        }
      },
      { title: name, paneKey }
    )
    const askId = await registerAsk(quirkyPage, {
      paneKey,
      worktreeId,
      questionId: 'merge',
      question
    })
    try {
      await openNeedsYou(quirkyPage)
      const panel = quirkyPage.getByTestId('needs-you-panel')
      const row = panel.locator('[data-needs-you-row]').filter({ hasText: question })
      await expect(row).toBeVisible()
      await expect(row).toContainText(name)
      await expect(row).not.toContainText(askId)
      await quirkyPage.screenshot({
        path: testInfo.outputPath('appearance-screenshots/named-agent-question.png')
      })
      await row.getByRole('button', { name: question, exact: true }).click()
      await expect(panel.getByRole('textbox', { name: question })).toBeVisible()
    } finally {
      await cancelAsk(quirkyPage, askId)
    }
  })

  test('names a worker question by its job instead of its generated terminal id', async ({
    quirkyPage,
    electronApp
  }, testInfo) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const client = new RuntimeClient(userDataDir, 30_000, null, null)
    const resolved = await client.call<{ terminal: { handle: string } }>('terminal.resolvePane', {
      paneKey
    })
    const handle = resolved.result.terminal.handle
    await expect
      .poll(async () => {
        const listed = await client.call<RuntimeTerminalListResult>('terminal.list')
        return listed.result.terminals.find((terminal) => terminal.handle === handle)?.incarnationId
      })
      .toBeTruthy()
    const name = 'Mute a repository for a while'
    const question = 'How long should a mute last?'
    const run = await client.call<{ run: { id: string } }>('orchestration.runCreate', {
      objective: name,
      from: handle
    })
    const task = await client.call<{ task: { id: string } }>('orchestration.taskCreate', {
      run: run.result.run.id,
      callerTerminalHandle: handle,
      spec: 'Implement repository muting in the digest.',
      taskTitle: name
    })
    await client.call('orchestration.dispatch', {
      run: run.result.run.id,
      task: task.result.task.id,
      from: handle,
      to: handle
    })
    await client.call('terminal.rename', {
      terminal: handle,
      title: `worker-${task.result.task.id}`
    })
    const askId = await registerAsk(quirkyPage, {
      paneKey,
      worktreeId,
      questionId: 'duration',
      question
    })
    try {
      await openNeedsYou(quirkyPage)
      const panel = quirkyPage.getByTestId('needs-you-panel')
      const row = panel.locator('[data-needs-you-row]').filter({ hasText: question })
      await expect(row).toBeVisible()
      await expect(row.locator('[data-needs-you-origin]')).toHaveAttribute(
        'title',
        new RegExp(name)
      )
      await expect(row.locator('[data-needs-you-origin]')).toContainText('Mute')
      await expect(row).not.toContainText(task.result.task.id)
      await expect(row).not.toContainText(askId)
      await quirkyPage.screenshot({
        path: testInfo.outputPath('appearance-screenshots/worker-job-question.png')
      })
      await row.getByRole('button', { name: question, exact: true }).click()
      await expect(panel.getByRole('textbox', { name: question })).toBeVisible()
    } finally {
      await cancelAsk(quirkyPage, askId)
    }
  })

  test('lists a pending ask in Needs you without taking over the sidebar', async ({
    quirkyPage
  }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const question = 'Ready to deploy the release build?'
    await quirkyPage.evaluate(() => window.__store?.getState().setRightSidebarTab('source-control'))

    const askId = await registerAsk(quirkyPage, { paneKey, worktreeId, questionId: 'q1', question })

    await expect(quirkyPage.getByRole('button', { name: '1 needs you' })).toBeVisible({
      timeout: 10_000
    })
    expect(await readSidebarRoute(quirkyPage)).toBe('source-control')
    await openAskCard(quirkyPage, question)

    await cancelAsk(quirkyPage, askId)
  })

  test('drops the ask from Needs you once it clears', async ({ quirkyPage }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const question = 'Retire the old stack?'
    await quirkyPage.evaluate(() => window.__store?.getState().setRightSidebarTab('source-control'))
    const askId = await registerAsk(quirkyPage, { paneKey, worktreeId, questionId: 'q1', question })
    await expect(quirkyPage.getByRole('button', { name: '1 needs you' })).toBeVisible({
      timeout: 10_000
    })

    await cancelAsk(quirkyPage, askId)

    await expect(quirkyPage.getByRole('button', { name: 'Nothing needs you' })).toBeVisible({
      timeout: 10_000
    })
    expect(await readSidebarRoute(quirkyPage)).toBe('source-control')
  })

  test('answering resolves the blocked wait and collapses the card', async ({ quirkyPage }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const questionId = 'q1'
    const question = 'What should the release notes say?'
    const answerText = 'Fixed the release build pipeline.'

    const askId = await registerAsk(quirkyPage, { paneKey, worktreeId, questionId, question })
    const field = await openAskCard(quirkyPage, question)
    await field.fill(answerText)
    await quirkyPage.getByRole('button', { name: 'Submit' }).click()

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

    await expect(askRow(quirkyPage, question)).toHaveCount(0, { timeout: 10_000 })
  })

  test('restores a pending ask with its partial draft intact after a renderer remount', async ({
    quirkyPage
  }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const questionId = 'q1'
    const question = 'Which branch should this ship from?'
    const draftText = 'release/1.4 pending one more fix'

    const askId = await registerAsk(quirkyPage, { paneKey, worktreeId, questionId, question })
    const field = await openAskCard(quirkyPage, question)
    await field.fill(draftText)
    // The card debounces ask.updatePartial; the replay below must run against a draft the
    // registry already holds, or it would only prove the field kept its own state.
    await expect
      .poll(() => readPersistedDraft(quirkyPage, { askId, questionId }), {
        timeout: 10_000,
        message: 'the draft never reached ask.updatePartial'
      })
      .toBe(draftText)

    await replayAskHydration(quirkyPage)

    // The regression this guards: a card that merely exists post-restart is not enough — the
    // hydrated draft must reach the field, or the user's in-progress answer is silently lost.
    await expect(field).toBeVisible({ timeout: 10_000 })
    await expect(field).toHaveValue(draftText)

    await cancelAsk(quirkyPage, askId)
  })

  test('clears a resolved ask and surfaces the next queued one on its own', async ({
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
    await expect(askRow(quirkyPage, second)).toBeVisible({ timeout: 10_000 })
    await expect(askRow(quirkyPage, first)).toHaveCount(0)
    await askRow(quirkyPage, second).getByRole('button', { name: second, exact: true }).click()
    await expect(quirkyPage.getByRole('textbox', { name: second })).toBeVisible()

    await cancelAsk(quirkyPage, secondAskId)
  })

  test('jumps back from Needs you to an ask on a background tab', async ({ quirkyPage }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const question = 'Which tab owns this question?'
    const askId = await registerAsk(quirkyPage, { paneKey, worktreeId, questionId: 'q1', question })
    const readActiveTabId = (): Promise<string | null | undefined> =>
      quirkyPage.evaluate(() => window.__store?.getState().activeTabId)
    const askTabId = await readActiveTabId()

    await quirkyPage.evaluate((id) => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('store unavailable')
      }
      const tab = state.createTab(id, undefined, undefined, { activate: true })
      state.setActiveTab(tab.id)
      state.setActiveTabType('terminal', id)
    }, worktreeId)
    await expect.poll(readActiveTabId).not.toBe(askTabId)

    await openAskCard(quirkyPage, question)
    await askRow(quirkyPage, question).getByRole('button', { name: 'Go to source' }).click()

    await expect.poll(readActiveTabId, { timeout: 10_000 }).toBe(askTabId)
    await cancelAsk(quirkyPage, askId)
  })

  test('scrolls a long card and keeps Submit reachable inside the panel', async ({
    quirkyPage
  }) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const first = 'Tall card question 0?'
    const askId = await registerAsk(quirkyPage, {
      paneKey,
      worktreeId,
      questionId: 'q0',
      question: first,
      // the most questions an ask allows, each long enough to overflow any full-height sidebar
      followUps: Array.from(
        { length: 9 },
        (_, index) => `Tall card question ${index + 1}? ${'More context to read. '.repeat(20)}`
      )
    })

    await openNeedsYou(quirkyPage)
    await quirkyPage
      .locator('[data-needs-you-row]')
      .getByRole('button', { name: `${first} (+9 more)`, exact: true })
      .click()
    await expect(quirkyPage.getByRole('textbox', { name: first })).toBeVisible({ timeout: 10_000 })

    // the titlebar count opens the list in the Avatar panel
    const panel = quirkyPage.getByRole('region', { name: 'Avatar', exact: true })
    const submit = panel.getByRole('button', { name: 'Submit' })
    await expect(submit).not.toBeInViewport()
    await submit.scrollIntoViewIfNeeded()
    await expect(submit).toBeInViewport({ ratio: 1 })
    const panelBox = await panel.boundingBox()
    const submitBox = await submit.boundingBox()
    expect(panelBox).not.toBeNull()
    expect(submitBox).not.toBeNull()
    expect(submitBox!.y + submitBox!.height).toBeLessThanOrEqual(panelBox!.y + panelBox!.height)

    await cancelAsk(quirkyPage, askId)
  })
})
