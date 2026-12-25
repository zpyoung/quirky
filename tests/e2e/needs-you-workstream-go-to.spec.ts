import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import { needsYouItemView } from '../../src/shared/needs-you/needs-you-types'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

// the question from the report, raised by the Workstreams plugin with no pane or worktree
const QUESTION =
  'What should the week page compare with last week? A) change counts, total and per repo (recommended). B) total and per repo, plus by category. C) one total line per week. (I could not read WRK2-11: the tracker returned scope_denied.'
const TITLE = QUESTION.slice(0, 200)

test('Go to workstream says so when this window cannot open the question', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const now = Date.now()
  const holdKey = 'plugin-approval:runtime:paired-box:quirky.workstreams:project:digest:corr-1'
  const item: InboxItem = {
    id: 'itm_week_page',
    kind: 'workstream-decision',
    source: { kind: 'plugin-choice', id: holdKey },
    originalText: QUESTION,
    title: TITLE,
    context: QUESTION,
    answerOptions: [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' }
    ],
    floor: null,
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
  // a paired host's Workstreams page never opens in this window, so the click has to explain itself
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
  const row = page
    .getByTestId('needs-you-panel')
    .locator('[data-needs-you-row]')
    .filter({ hasText: TITLE })
  await expect(row).toBeVisible()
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
