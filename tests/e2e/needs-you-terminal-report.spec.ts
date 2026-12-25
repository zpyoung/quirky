import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import { needsYouItemView } from '../../src/shared/needs-you/needs-you-types'
import { finishedTurnOfferInput } from '../../src/main/avatar/avatar-offer-inputs'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const REPORT =
  '**Done.** WRK2-13: Pin a change so it stays at the top of the digest is in.\n\n- Service: pins survive a restart\n- Web page: a pin button on each change'
const TITLE = 'Claude: Done. WRK2-13: Pin a change so it stays at the top of the digest is in.'

test('a terminal agent report in Updates names the agent and opens to the report', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const now = Date.now()
  const item: InboxItem = {
    ...finishedTurnOfferInput({
      terminalHandle: 'term-digest',
      paneKey: 'tab:11111111-1111-4111-8111-111111111111',
      workspaceId: 'folder:workday-digest-service',
      turnId: 'process-one-report-1',
      agentType: 'claude',
      lastAssistantMessage: REPORT
    }),
    id: 'itm_terminal_report',
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'held',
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
        'runtime:report-evidence': {
          hostKey: 'runtime:report-evidence',
          environmentId: 'report-evidence',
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
  const row = page.locator('[data-needs-you-update][data-item-kind="finished"]').filter({
    hasText: TITLE
  })
  await expect(row).toBeVisible()
  await expect(row).not.toContainText('An agent has a report ready')
  await row.getByRole('button', { name: TITLE, exact: true }).click()
  await expect(
    row.getByText('Web page: a pin button on each change', { exact: false })
  ).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/needs-you-terminal-report.png')
  })
})
