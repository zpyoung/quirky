/**
 * A loop on a server waits for a person: a paired desktop shows the pending restore once across a
 * restart, declines it with the keyboard, and stopping the loop withdraws the next one.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { mkdir } from 'node:fs/promises'
import type { AdaptiveLoopConfig } from '../../src/shared/fork-loops/adaptive-objective'
import type { PendingLoopDecision } from '../../src/shared/fork-loops/loop-owner-decision'
import { toWebTerminalSurfaceTabId } from '../../src/shared/terminal-surface-id'
import { createIdleLoopAgent } from './helpers/idle-loop-agent'
import { openTab } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { startPairedLoopRun } from './helpers/paired-loop-host-run'
import { writePendingLoopDecision } from './helpers/pending-loop-decision'
import { expect, test } from './helpers/quirky-app'

const agent = createIdleLoopAgent()
test.afterAll(() => agent.remove())

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'check-1',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'command', command: 'false', timeoutSeconds: 30 }
      }
    ]
  }
}

function proposal(id: string): PendingLoopDecision {
  return {
    id,
    kind: 'restore',
    objectiveRevision: 1,
    proposedAt: Date.now(),
    title: 'Restore the files from iteration 2',
    reason: 'The checks passed after iteration 2 and fail now.',
    evidenceIteration: null,
    preview: {
      files: [{ path: 'src/parser.ts', change: 'restore' }],
      moreFiles: 0,
      keeps: ['Notes'],
      cannotUndo: []
    }
  }
}

test('a pending restore survives a restart once and changes nothing when declined or stopped', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(600_000)
  const run = await startPairedLoopRun(agent, testRepoPath, { name: 'Restore loop', adaptive })
  const { host, worktreeId, hostTabId, loopId, readLoop } = run
  let client: PairedElectronClient | null = null
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  try {
    const restartWith = (decision?: PendingLoopDecision): Promise<void> =>
      host.restartServeProcess({
        betweenProcesses: async () => {
          if (decision) {
            await writePendingLoopDecision(host.userDataDir, loopId, decision)
          }
        }
      })
    await restartWith(proposal('decision-1'))
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-owner-decision')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const card = rail.getByRole('region', { name: 'Decision needed' })
    const keep = card.getByRole('button', { name: 'Keep current work' })

    await test.step('the card names the change and the reason it can not be approved', async () => {
      await expect(card).toBeVisible({ timeout: 60_000 })
      await expect(card.getByText('Will restore 1 file')).toBeVisible()
      await expect(card.getByRole('button', { name: 'Restore files' })).toBeDisabled()
      await expect(
        card.getByText('The saved files for this checkpoint are no longer available.')
      ).toBeVisible()
      await expect(rail.getByRole('button', { name: 'Resume' })).toBeDisabled()
      await page.screenshot({
        path: testInfo.outputPath('appearance-screenshots', 'loop-decision-pending.png')
      })
    })

    await test.step('a restart keeps exactly one card', async () => {
      await restartWith()
      await expect(keep).toBeEnabled({ timeout: 120_000 })
      await expect(card).toHaveCount(1)
      expect((await readLoop()).ownerDecisions?.pending?.id).toBe('decision-1')
    })

    await test.step('declining with the keyboard leaves the loop paused', async () => {
      await keep.focus()
      await page.keyboard.press('Enter')
      await expect(card).toBeHidden({ timeout: 30_000 })
      await expect(
        rail.getByText('Kept the current work. Resume when you are ready.')
      ).toBeVisible()
      await page.screenshot({
        path: testInfo.outputPath('appearance-screenshots', 'loop-decision-declined.png')
      })
      await expect(rail.getByRole('button', { name: 'Resume' })).toBeEnabled()
      expect(await readLoop()).toMatchObject({
        state: 'paused',
        ownerDecisions: { last: { id: 'decision-1', state: 'declined' } }
      })
    })

    await test.step('stopping the loop withdraws the next proposal', async () => {
      await restartWith(proposal('decision-2'))
      await expect(card).toBeVisible({ timeout: 120_000 })
      await rail.getByRole('button', { name: 'Stop', exact: true }).click()
      await rail.getByRole('button', { name: 'Now', exact: true }).click()
      await expect(card).toBeHidden({ timeout: 30_000 })
      expect(await readLoop()).toMatchObject({
        state: 'stopped',
        ownerDecisions: { last: { id: 'decision-2', state: 'superseded' } }
      })
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
