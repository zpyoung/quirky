import type { ElectronApplication } from '@stablyai/playwright-test'
import { HEIMDALL_CHANNELS } from '../../src/shared/fork-heimdall/api'
import type { WatcherDetail } from '../../src/shared/fork-heimdall/fleet-types'
import type { DispatchPlannerAction } from '../../src/shared/fork-heimdall-objective/objective-actions'
import { REQUIREMENT_FIXTURE_BRIEF } from '../../src/shared/fork-heimdall-objective/requirement-contract-fixtures'
import { openEnforcedObjective } from './helpers/objective-enrollment'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

type RepairDecision = Omit<DispatchPlannerAction, 'contentIdentity' | 'evidenceKey'>

const SECOND_CORRECTION: RepairDecision = {
  kind: 'dispatch-planner',
  capability: 'plan',
  visibility: 'local',
  revisionNumber: 1,
  reason: 'replan-after-block',
  plannerMode: 'repair',
  repairOrdinal: 2,
  repairRevisionId: 'revision-1',
  approvalRequired: true,
  unmetRequirementIds: ['R2'],
  attemptedTaskKeys: ['reuse-request-id'],
  summary:
    'Already applied: reuse-request-id.\nR2 is missing: A lost acknowledgement still starts a second run.'
}

/** The run only reaches this decision after real workers miss twice, so its first approval stands in. */
async function presentRepairDecision(app: ElectronApplication): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, { method, repair }) => {
      if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
        throw new Error('Missing Electron invoke registry')
      }
      const original = ipcMain._invokeHandlers.get('runtime:call')
      if (typeof original !== 'function') {
        throw new Error('Missing IPC handler: runtime:call')
      }
      ipcMain.removeHandler('runtime:call')
      ipcMain.handle('runtime:call', async (event, args: { method?: string }) => {
        const response: { ok: boolean; result?: WatcherDetail } = await original(event, args)
        if (args?.method !== method || !response.ok || !response.result) {
          return response
        }
        const { ledger, traces } = response.result
        return {
          ...response,
          result: {
            ...response.result,
            ledger: {
              ...ledger,
              entries: ledger.entries.map((entry) =>
                entry.kind === 'escalation' && entry.approvalScope
                  ? { ...entry, approvalScope: { ...entry.approvalScope, actionKind: repair.kind } }
                  : entry
              )
            },
            traces: traces.map((trace) =>
              trace.decision?.action
                ? {
                    ...trace,
                    decision: {
                      action: {
                        ...repair,
                        contentIdentity: trace.decision.action.contentIdentity,
                        evidenceKey: trace.decision.action.evidenceKey
                      }
                    }
                  }
                : trace
            )
          }
        }
      })
    },
    { method: HEIMDALL_CHANNELS.detail, repair: SECOND_CORRECTION }
  )
}

test('a second requirement miss shows what was tried and what can be done', async ({
  electronApp,
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await presentRepairDecision(electronApp)
  await openEnforcedObjective(page, worktreeId, REQUIREMENT_FIXTURE_BRIEF)

  const escalations = page.getByRole('region', { name: 'Open escalations' })
  await expect(escalations).toContainText('Approve one more correction, change the requirements', {
    timeout: 30_000
  })
  await expect(escalations).toContainText('reuse-request-id')
  await expect(escalations).toContainText('A lost acknowledgement still starts a second run.')
  await expect(escalations.getByRole('button', { name: 'Approve: Start planner' })).toBeVisible()
  await escalations.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/objective-requirement-repair-decision.png')
  })
})
