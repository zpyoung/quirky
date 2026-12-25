/**
 * A loop on a server waits for a person: a paired desktop shows the pending restore once across a
 * restart, declines it with the keyboard, and stopping the loop withdraws the next one. A loop that
 * asked by itself restores its real files once a person approves, and one that is stuck starts a
 * fresh session only after a yes.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { AdaptiveLoopConfig } from '../../src/shared/fork-loops/adaptive-objective'
import type { LoopAgentsReport } from '../../src/shared/fork-loops/loop-agent-report'
import type { PendingLoopDecision } from '../../src/shared/fork-loops/loop-owner-decision'
import { toWebTerminalSurfaceTabId } from '../../src/shared/terminal-surface-id'
import { cleanupTestRepository } from './global-teardown'
import { createIdleLoopAgent } from './helpers/idle-loop-agent'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { openTab } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { startPairedLoopRun } from './helpers/paired-loop-host-run'
import { writePendingLoopDecision } from './helpers/pending-loop-decision'
import { expect, test } from './helpers/quirky-app'
import { createSeededTestRepo } from './helpers/seeded-test-repo'

const agent = createIdleLoopAgent()
const worseningAgent = createMeasuredLoopAgent([
  { 'score.txt': '70' },
  { 'score.txt': '90', 'attempt.txt': 'made by the failed attempt' }
])
// it finishes every turn and changes nothing, so the loop gets stuck
const stuckAgent = createMeasuredLoopAgent([])
test.afterAll(() => {
  for (const { remove } of [agent, worseningAgent, stuckAgent]) {
    remove()
  }
})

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

test('an approved restore puts back the files of the best result, once', async () => {
  const testInfo = test.info()
  test.setTimeout(600_000)
  const workspace = createSeededTestRepo({ publishPath: false })
  const contentOf = (name: string): string | null => {
    const file = path.join(workspace, name)
    return existsSync(file) ? readFileSync(file, 'utf8') : null
  }
  let client: PairedElectronClient | null = null
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const { host, worktreeId, hostTabId, readLoop } = await startPairedLoopRun(
    worseningAgent,
    workspace,
    {
      name: 'Asking loop',
      kind: 'git',
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'improve',
          metric: {
            command: 'cat score.txt 2>/dev/null || echo 100',
            timeoutSeconds: 30,
            unit: 'ms'
          },
          direction: 'decrease',
          minimumChange: 5
        }
      },
      config: { checkpoints: { version: 1, explorationIterations: 0, recovery: 'ask' } }
    }
  )
  try {
    await expect
      .poll(async () => (await readLoop()).ownerDecisions?.pending?.kind, { timeout: 240_000 })
      .toBe('restore')
    expect(contentOf('score.txt')).toBe('90')
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-approved-restore')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const card = rail.getByRole('region', { name: 'Decision needed' })
    await expect(card.getByText(/^Restore checkpoint \d+ \(70 ms\)\?$/)).toBeVisible({
      timeout: 60_000
    })
    await expect(card.getByText('Will restore 1 file · Will remove 1 file')).toBeVisible()
    await card.getByRole('button', { name: 'Show files' }).click()
    await expect(card.getByRole('listitem')).toHaveText([
      /Remove.*attempt\.txt/,
      /Restore.*score\.txt/
    ])
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots', 'loop-restore-approval.png')
    })
    const restore = card.getByRole('button', { name: 'Restore files' })
    await expect(restore).toBeEnabled()
    await restore.focus()
    await page.keyboard.press('Enter')
    await expect(card).toBeHidden({ timeout: 60_000 })
    await expect(rail.getByText('Restored the files.')).toBeVisible()
    expect(contentOf('score.txt')).toBe('70')
    expect(contentOf('attempt.txt')).toBeNull()
    expect(await readLoop()).toMatchObject({
      state: 'paused',
      iterationsCompleted: 2,
      ownerDecisions: { last: { kind: 'restore', state: 'applied' } }
    })
  } finally {
    await client?.dispose()
    await host.dispose()
    cleanupTestRepository(workspace)
  }
})

test('a stuck loop starts a fresh session only after a yes', async ({ testRepoPath }, testInfo) => {
  test.setTimeout(600_000)
  let client: PairedElectronClient | null = null
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const { host, worktreeId, hostTabId, loopId, readLoop } = await startPairedLoopRun(
    stuckAgent,
    testRepoPath,
    {
      name: 'Stuck loop',
      adaptive,
      config: {
        agents: { version: 1, exploration: 'new-approach', pool: [], maxChanges: 1 },
        resetApproval: 'ask'
      }
    }
  )
  const steps = async (): Promise<string[]> =>
    (await host.client.call<LoopAgentsReport>('loops:agents', { loopId })).result.changes.map(
      ({ step }) => step
    )
  try {
    await expect
      .poll(async () => (await readLoop()).ownerDecisions?.pending?.kind, { timeout: 300_000 })
      .toBe('reset')
    expect(await steps()).toEqual([])
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-reset-approval')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const card = rail.getByRole('region', { name: 'Decision needed' })
    await expect(card.getByText('Start a fresh session?')).toBeVisible({ timeout: 60_000 })
    await expect(card.getByText(/^Keeps: All files in the workspace/)).toBeVisible()
    await expect(card.getByText(/^Can't undo: .*One fresh start/)).toBeVisible()
    await expect(rail.getByRole('button', { name: 'Resume' })).toBeDisabled()
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots', 'loop-reset-approval.png')
    })
    const approve = card.getByRole('button', { name: 'Start fresh' })
    await approve.focus()
    await page.keyboard.press('Enter')
    await expect(card).toBeHidden({ timeout: 30_000 })
    await expect(
      rail.getByText('Approved. The fresh session starts when you resume.')
    ).toBeVisible()
    expect(await steps()).toEqual([])
    await rail.getByRole('button', { name: 'Resume' }).click()
    await expect.poll(steps, { timeout: 240_000 }).toEqual(['reset'])
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
