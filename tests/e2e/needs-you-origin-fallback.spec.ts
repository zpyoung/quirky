import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import { needsYouItemView } from '../../src/shared/needs-you/needs-you-types'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const TITLE = 'The avatar wants to: Remove these 23 merged worktrees from Quirky and git'

test('an approval without a workspace names the avatar rather than its ask id', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const now = Date.now()
  const item: InboxItem = {
    id: 'itm_cleanup_origin',
    kind: 'approval',
    source: { kind: 'ask', id: 'ask_287c7c80-2438-45c7-b6b7-20c621548a41' },
    originalText: TITLE,
    title: TITLE,
    floor: null,
    blocked: true,
    informational: false,
    holdKey: 'approval:local:ask_287c7c80-2438-45c7-b6b7-20c621548a41',
    directNotice: null,
    origin: {
      workspaceLabel: null,
      workstreamLabel: null,
      projectLabel: null,
      workspaceKind: null,
      worktreeId: null,
      paneKey: null,
      workstreamId: null,
      loopLabel: null,
      agentLabel: 'The avatar'
    },
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: now,
    updatedAt: now
  }
  await page.evaluate((item) => {
    const store = window.__store
    if (!store) {
      throw new Error('Quirky store is unavailable')
    }
    store.setState({
      needsYouHosts: {
        ...store.getState().needsYouHosts,
        'runtime:origin-evidence': {
          hostKey: 'runtime:origin-evidence',
          environmentId: 'origin-evidence',
          label: 'Evidence host',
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
  const origin = row.locator('[data-needs-you-origin]')
  await expect(origin).toHaveAttribute('title', 'Evidence host · The avatar')
  await expect(origin).not.toContainText('ask_')
  await expect(origin).toContainText('The avatar')
  await row.getByRole('button', { name: TITLE, exact: true }).click()
  await expect(row.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/needs-you-avatar-origin.png')
  })
})
