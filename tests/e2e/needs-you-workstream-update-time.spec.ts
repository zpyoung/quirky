import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import { needsYouItemView } from '../../src/shared/needs-you/needs-you-types'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const HOUR_MS = 60 * 60 * 1000
const JOBS = [
  { name: 'WRK3-3: Copy a week of the digest as Markdown', hoursAgo: 20 },
  { name: 'Notes on changes', hoursAgo: 19 },
  { name: 'Bring today up to date', hoursAgo: 3 }
]

test('finished workstreams in Updates lead with their name and when they reported', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const now = Date.now()
  // an app update delivers every recent report at once, so all rows arrive now
  const items = JOBS.map(({ name, hoursAgo }, index): InboxItem => {
    const question = `${name}\n\nReported: Service PR #16 and web PR #15 merged after independent review.\n\nNext: Open the digest waiting list to see the oldest pull requests first.`
    return {
      id: `itm_workstream_update_${index}`,
      kind: 'agent-finished',
      source: { kind: 'plugin-choice', id: `summary:ws-${index}:1` },
      originalText: question,
      title: name,
      context: question.split('\n').slice(1).join('\n').trim(),
      floor: null,
      blocked: false,
      informational: true,
      holdKey: `plugin-approval:local:quirky.workstreams:summary:ws-${index}:1`,
      directNotice: null,
      origin: {
        workspaceLabel: 'Workstreams',
        workstreamLabel: null,
        projectLabel: null,
        workspaceKind: null,
        worktreeId: null,
        paneKey: null,
        workstreamId: null,
        loopLabel: null,
        agentLabel: null
      },
      occurredAt: now - hoursAgo * HOUR_MS,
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
  })
  await page.evaluate((views) => {
    const store = window.__store
    if (!store) {
      throw new Error('Quirky store is unavailable')
    }
    store.setState({
      needsYouHosts: {
        ...store.getState().needsYouHosts,
        'runtime:workstream-updates': {
          hostKey: 'runtime:workstream-updates',
          environmentId: 'workstream-updates',
          label: 'Workstream host',
          mode: 'ledger',
          items: views,
          waitingWorktreeIds: new Set<string>(),
          endedRevision: 0
        }
      }
    })
  }, items.map(needsYouItemView))
  await page.locator('[data-rail-tool="needs-you"]').click()
  const panel = page.getByTestId('needs-you-panel')
  for (const { name, hoursAgo } of JOBS) {
    const row = panel.locator('[data-needs-you-update]').filter({ hasText: name })
    await expect(row.getByRole('button', { name, exact: true })).toBeVisible()
    await expect(row).toContainText(`${hoursAgo}h`)
    await expect(row).not.toContainText('Workstream update')
  }
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/needs-you-workstream-update-time.png')
  })
})
