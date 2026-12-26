import type { Page } from '@stablyai/playwright-test'
import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import { needsYouItemView } from '../../src/shared/needs-you/needs-you-types'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

// the question from the report, raised by the Workstreams plugin with no pane or worktree
const QUESTION =
  'What should the week page compare with last week? A) change counts, total and per repo (recommended). B) total and per repo, plus by category. C) one total line per week. (I could not read WRK2-11: the tracker returned scope_denied.'
const TITLE = QUESTION.slice(0, 200)

type Question = Pick<InboxItem, 'originalText' | 'title' | 'context' | 'answerOptions' | 'floor'>

/** Shows a Workstreams question of a paired host, whose Workstreams page never opens here. */
async function showQuestion(page: Page, question: Question) {
  const now = Date.now()
  const holdKey = 'plugin-approval:runtime:paired-box:quirky.workstreams:project:digest:corr-1'
  const item: InboxItem = {
    id: 'itm_week_page',
    kind: 'workstream-decision',
    source: { kind: 'plugin-choice', id: holdKey },
    ...question,
    blocked: true,
    informational: false,
    holdKey,
    directNotice: null,
    origin: {
      projectLabel: 'workday-digest-service',
      workspaceLabel: 'Workstreams',
      workspaceKind: null,
      worktreeId: null,
      paneKey: null,
      workstreamId: null,
      workstreamLabel: null,
      loopLabel: null,
      agentLabel: null
    },
    hostId: 'runtime:paired-box',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: now - 21 * 60_000,
    updatedAt: now - 21 * 60_000
  }
  await page.evaluate((item) => {
    const store = window.__store
    if (!store) {
      throw new Error('Quirky store is unavailable')
    }
    store.setState({
      needsYouHosts: {
        ...store.getState().needsYouHosts,
        'runtime:paired-box': {
          hostKey: 'runtime:paired-box',
          environmentId: 'paired-box',
          label: 'Paired box',
          mode: 'ledger',
          items: [item],
          waitingWorktreeIds: new Set<string>(),
          endedRevision: 0
        }
      }
    })
  }, needsYouItemView(item))
  await page.locator('[data-rail-tool="needs-you"]').click()
  const panel = page.getByTestId('needs-you-panel')
  const row = panel.locator('[data-needs-you-row]').filter({ hasText: question.title })
  await expect(row).toBeVisible()
  return { panel, row }
}

test('Go to workstream says so when this window cannot open the question', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  // that page never opens in this window, so the click has to explain itself
  const { row } = await showQuestion(page, {
    originalText: QUESTION,
    title: TITLE,
    context: QUESTION,
    answerOptions: [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' }
    ],
    floor: null
  })
  await row.getByRole('button', { name: TITLE, exact: true }).click()
  await row.getByRole('button', { name: 'Go to workstream' }).click()
  const toast = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: "Couldn't open where this came from in this window." })
  await expect(toast).toBeVisible()
  await expect(toast).toHaveAttribute('data-mounted', 'true')
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/needs-you-workstream-go-to.png'),
    animations: 'disabled'
  })
})

test('a paired agent asking to close a workstream names what would be deleted', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const title = 'Close workstream "Checkout" and delete 2 checkouts?'
  const details = [
    "An agent on a paired device asked for this. Closing stops the workstream's agents and archives it.",
    '',
    'These checkouts would be deleted, and any terminal or chat still open in them is closed:',
    '- "api" (branch "ws/checkout-api", commit a1b2c3d): 3 commits aren\'t pushed.',
    '- "web" (branch "ws/checkout-web", commit 9f8e7d6): Quirky can\'t tell whether its commits are pushed.',
    '',
    'If the members or these checkouts change before this runs, nothing is closed.'
  ].join('\n')
  const { panel, row } = await showQuestion(page, {
    originalText: `${title}\n${details}`,
    title,
    context: details,
    answerOptions: [
      { id: 'approve', label: 'Close and delete 2 checkouts' },
      { id: 'reject', label: 'Keep it open' }
    ],
    floor: 'irreversible'
  })
  await expect(row.getByRole('button', { name: 'Close and delete 2 checkouts' })).toHaveCount(0)
  await row.getByRole('button', { name: 'Review before deciding' }).click()
  const detail = panel.locator('[data-needs-you-floor-detail]')
  await expect(detail).toContainText("3 commits aren't pushed.")
  await expect(detail.getByRole('button', { name: 'Close and delete 2 checkouts' })).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Keep it open' })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/needs-you-workstream-close-request.png'),
    animations: 'disabled'
  })
})
