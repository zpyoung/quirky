/**
 * A desktop paired to a `quirky serve` controls a loop that runs on that server: the loop rail
 * shows beside the server's terminal in a folder workspace, an edit made there reaches the server,
 * and while the server is down the rail keeps its last state with every action off. Once the server
 * answers again nothing the user pressed before is sent. An adaptive loop made and edited with the
 * CLI keeps its allowance and its one pending decision across the same outage.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import type { LoopBudgetReport } from '../../src/shared/fork-loops/loop-budget-report'
import type { LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import { toWebTerminalSurfaceTabId } from '../../src/shared/terminal-surface-id'
import { cleanupTestRepository } from './global-teardown'
import { quirkyCliResult } from './helpers/compiled-quirky-cli'
import { createIdleLoopAgent } from './helpers/idle-loop-agent'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import {
  hostTabIdOf,
  startPairedLoopHost,
  startPairedLoopRun
} from './helpers/paired-loop-host-run'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { openTab } from './helpers/paired-desktop-server-terminal-tab'
import { expect, test } from './helpers/quirky-app'
import { createSeededTestRepo } from './helpers/seeded-test-repo'

const agent = createIdleLoopAgent()
const worseningAgent = createMeasuredLoopAgent([{ 'score.txt': '70' }, { 'score.txt': '90' }])
test.afterAll(() => {
  agent.remove()
  worseningAgent.remove()
})

test('a paired desktop controls a loop on its server and replays nothing after an outage', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(480_000)
  const { host, worktreeId, hostTabId, readLoop } = await startPairedLoopRun(agent, testRepoPath, {
    name: 'Paired loop'
  })
  let client: PairedElectronClient | null = null
  try {
    client = await launchPairedElectronClient(host.offer, testInfo, 'paired-loop-controls')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const lostContact = rail.getByText(
      "Quirky can't reach this host. Actions return when it reconnects."
    )

    await test.step('an edit made on the desktop reaches the server', async () => {
      await expect(rail.getByRole('heading', { name: 'Paired loop' })).toBeVisible({
        timeout: 30_000
      })
      await rail.getByRole('button', { name: 'Edit', exact: true }).click()
      await rail.getByLabel('Maximum iterations').fill('5')
      await rail.getByRole('button', { name: 'Save' }).click()
      await expect(rail.getByRole('button', { name: 'Save' })).toBeHidden()
      expect((await readLoop()).config.caps).toEqual({ maxIterations: 5 })
    })

    await test.step('an outage keeps the last state and turns every action off', async () => {
      await rail.getByRole('button', { name: 'Stop', exact: true }).click()
      await expect(rail.getByRole('button', { name: 'Now', exact: true })).toBeEnabled()
      await host.restartServeProcess({
        betweenProcesses: async () => {
          await expect(lostContact).toBeVisible({ timeout: 60_000 })
          await expect(rail.getByText(/This may be out of date/)).toBeVisible()
          await expect(rail.getByRole('heading', { name: 'Paired loop' })).toBeVisible()
          for (const name of ['Steer…', 'Edit', 'Stop', 'Now', 'After this iteration']) {
            await expect(rail.getByRole('button', { name, exact: true })).toBeDisabled()
          }
          await page.screenshot({
            path: testInfo.outputPath('appearance-screenshots', 'paired-loop-host-lost.png')
          })
        }
      })
    })

    await test.step('the reconnected desktop shows the server state and sent nothing', async () => {
      await expect(lostContact).toBeHidden({ timeout: 120_000 })
      await expect(rail.getByRole('button', { name: 'Resume' })).toBeEnabled({ timeout: 60_000 })
      const loop = await readLoop()
      expect(loop.state).toBe('paused')
      expect(loop.config.caps).toEqual({ maxIterations: 5 })
    })

    await test.step('the desktop can stop the loop on the server', async () => {
      // reopened, because the prompt closes if the tab remounted after the outage
      await rail.getByRole('button', { name: 'Stop', exact: true }).click()
      await rail.getByRole('button', { name: 'Now', exact: true }).click()
      await expect.poll(async () => (await readLoop()).state, { timeout: 30_000 }).toBe('stopped')
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})

test('an adaptive loop from the CLI keeps its allowance and one decision across an outage', async () => {
  const testInfo = test.info()
  test.setTimeout(600_000)
  const workspace = createSeededTestRepo({ publishPath: false })
  let client: PairedElectronClient | null = null
  const { host, worktreeId } = await startPairedLoopHost(worseningAgent, workspace, { kind: 'git' })
  const cli = <T>(...args: string[]): Promise<T> =>
    quirkyCliResult<T>(host.userDataDir, ['loop', ...args])
  try {
    const settings = {
      agent: 'claude',
      worktree: `id:${worktreeId}`,
      name: 'Latency loop',
      prompt: 'Lower the latency',
      objective: 'improve',
      metric: 'cat score.txt 2>/dev/null || echo 100',
      unit: 'ms',
      better: 'lower',
      'min-change': '5',
      recovery: 'ask',
      'recovery-after': '2',
      'max-minutes': '120',
      'max-iterations': '20'
    }
    const { id: loopId } = await cli<LoopSnapshot>(
      'create',
      ...Object.entries(settings).flatMap(([flag, value]) => [`--${flag}`, value])
    )
    const show = (): Promise<LoopSnapshot> => cli<LoopSnapshot>('show', loopId)

    await test.step('the CLI edits the loop and reads the change back', async () => {
      // an iteration may be running, when a CLI outside Quirky can only make a limit stricter
      await cli('edit', loopId, '--max-minutes', '60', '--recovery-after', '0')
      expect((await show()).config).toMatchObject({
        caps: { maxActiveMinutes: 60, maxIterations: 20 },
        checkpoints: { recovery: 'ask', explorationIterations: 0 },
        adaptive: { objective: { kind: 'improve', direction: 'decrease', minimumChange: 5 } }
      })
    })

    await expect
      .poll(async () => (await show()).ownerDecisions?.pending?.kind, { timeout: 240_000 })
      .toBe('restore')
    const asked = await show()
    const spent = await cli<LoopBudgetReport>('budget', loopId)
    expect(spent.summary.activeMs.limit).toBe(60 * 60_000)
    expect(spent.summary.activeMs.spent).toBeGreaterThan(0)

    client = await launchPairedElectronClient(host.offer, testInfo, 'paired-loop-cli')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabIdOf(asked)))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const card = rail.getByRole('region', { name: 'Decision needed' })
    const keep = card.getByRole('button', { name: 'Keep current work' })

    await test.step('the outage changes neither the allowance nor the pending decision', async () => {
      await expect(card).toHaveCount(1, { timeout: 60_000 })
      await host.restartServeProcess({
        betweenProcesses: async () => {
          await expect(keep).toBeDisabled({ timeout: 60_000 })
        }
      })
      await expect(keep).toBeEnabled({ timeout: 120_000 })
      await expect(card).toHaveCount(1)
      const { summary } = await cli<LoopBudgetReport>('budget', loopId)
      expect(summary).toEqual(spent.summary)
      const loop = await show()
      expect(loop.ownerDecisions).toEqual(asked.ownerDecisions)
      expect(loop.iterationsCompleted).toBe(asked.iterationsCompleted)
    })

    await test.step('a resume from before the last edit is refused', async () => {
      await cli(
        'decide',
        loopId,
        '--decision',
        asked.ownerDecisions?.pending?.id ?? '',
        '--decline'
      )
      await expect(card).toBeHidden({ timeout: 30_000 })
      const stale = (await show()).revisions?.action
      expect(stale).toBeDefined()
      await cli('edit', loopId, '--max-iterations', '25')
      await expect(
        host.client.call('loops:resume', { loopId, expectedRevision: stale })
      ).rejects.toMatchObject({ code: 'loop_changed' })
      expect(await show()).toMatchObject({
        state: 'paused',
        iterationsCompleted: asked.iterationsCompleted,
        ownerDecisions: { last: { state: 'declined' } }
      })
    })
  } finally {
    await client?.dispose()
    await host.dispose()
    cleanupTestRepository(workspace)
  }
})
