/**
 * A loop on a server too old to take the answer to its decision: a paired desktop and the CLI show
 * the result it already has and the same reason, and neither sends anything the server can't take.
 * Once the server is updated, nothing pressed before is sent.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { mkdir } from 'node:fs/promises'
import {
  olderHostExpectation,
  pendingRestore
} from '../../src/shared/fork-loops/adaptive-loop.test-fixture'
import type { AdaptiveLoopConfig } from '../../src/shared/fork-loops/adaptive-objective'
import { ADAPTIVE_LOOP_CHANNELS } from '../../src/shared/fork-loops/adaptive-loop-api'
import { toWebTerminalSurfaceTabId } from '../../src/shared/terminal-surface-id'
import { runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { createIdleLoopAgent } from './helpers/idle-loop-agent'
import { openTab } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { recordPairedHostCalls } from './helpers/paired-host-call-log'
import { startPairedLoopRun } from './helpers/paired-loop-host-run'
import { writePendingLoopDecision } from './helpers/pending-loop-decision'
import { expect, test } from './helpers/quirky-app'

const agent = createIdleLoopAgent()
test.afterAll(() => agent.remove())

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'improve',
    metric: { command: 'echo 140', timeoutSeconds: 30, unit: 'ms', confirmReadings: 1 },
    direction: 'decrease',
    minimumChange: 5,
    target: 100
  }
}
const NEWER_METHODS = new Set<string>(Object.values(ADAPTIVE_LOOP_CHANNELS))

test('an older server keeps its result, says why, and is never sent what it can not take', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(600_000)
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const { host, worktreeId, hostTabId, loopId, readLoop } = await startPairedLoopRun(
    agent,
    testRepoPath,
    { name: 'Older loop', adaptive, extraEnv: { QUIRKY_E2E_OLDER_LOOP_HOST: '1' } }
  )
  let client: PairedElectronClient | null = null
  try {
    await expect
      .poll(async () => (await readLoop()).objective?.decision?.explanation.baseline?.value, {
        timeout: 60_000
      })
      .toBe(140)
    await host.restartServeProcess({
      betweenProcesses: () =>
        writePendingLoopDecision(host.userDataDir, loopId, {
          ...pendingRestore,
          evidenceIteration: null,
          proposedAt: Date.now()
        })
    })
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-older-paired-host')
    const { page } = client
    const readCalls = await recordPairedHostCalls(client.app)
    const unsupportedCalls = async (): Promise<unknown[]> =>
      (await readCalls()).filter(
        ({ method, params }) =>
          NEWER_METHODS.has(method) ||
          (method.startsWith('loops:') && JSON.stringify(params ?? {}).includes('expectedRevision'))
      )
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const card = rail.getByRole('region', { name: 'Decision needed' })
    const keep = card.getByRole('button', { name: 'Keep current work' })
    const restore = card.getByRole('button', { name: 'Restore files' })
    const result = rail.getByRole('region', { name: 'Goal' }).getByText('140 ms').first()

    await test.step('the desktop shows the result and one reason, and sends no answer', async () => {
      await expect(card).toBeVisible({ timeout: 60_000 })
      await expect(result).toBeVisible()
      await expect(card.getByText(olderHostExpectation.reasonText)).toHaveCount(1)
      for (const button of [keep, restore]) {
        await expect(button).toBeDisabled()
        await button.dispatchEvent('click')
      }
      await page.screenshot({
        path: testInfo.outputPath('appearance-screenshots', 'loop-older-host.png')
      })
      expect((await readCalls()).some(({ method }) => method.startsWith('loops:'))).toBe(true)
      expect(await unsupportedCalls()).toEqual([])
    })

    await test.step('the CLI shows the same result and reason, and sends no answer', async () => {
      const shown = await runCompiledQuirkyCli(host.userDataDir, ['loop', 'show', loopId])
      expect(shown.code).toBe(0)
      expect(shown.stdout).toContain('140 ms')
      expect(shown.stdout).toContain(olderHostExpectation.reasonText)
      expect(shown.stdout).not.toContain('loop decide')
      const refused = await runCompiledQuirkyCli(host.userDataDir, [
        'loop',
        'decide',
        loopId,
        '--decision',
        pendingRestore.id,
        '--decline'
      ])
      expect(refused.code).not.toBe(0)
      expect(`${refused.stdout}${refused.stderr}`).toContain(olderHostExpectation.reasonText)
      // this server could still act on an answer, so one that was sent would have changed it
      expect((await readLoop()).ownerDecisions?.pending?.id).toBe(pendingRestore.id)
    })

    await test.step('the updated server gets no answer until one is pressed again', async () => {
      await host.restartServeProcess({
        betweenProcesses: async () => {
          await expect(
            rail.getByText("Quirky can't reach this host. Actions return when it reconnects.")
          ).toBeVisible({ timeout: 60_000 })
          await expect(result).toBeVisible()
          await keep.dispatchEvent('click')
          await page.screenshot({
            path: testInfo.outputPath('appearance-screenshots', 'loop-older-host-lost.png')
          })
          delete host.env.QUIRKY_E2E_OLDER_LOOP_HOST
        }
      })
      await expect(keep).toBeEnabled({ timeout: 120_000 })
      const answers = async (): Promise<number> =>
        (await readCalls()).filter(({ method }) => method === ADAPTIVE_LOOP_CHANNELS.decide).length
      expect(await answers()).toBe(0)
      expect(await readLoop()).toMatchObject({
        state: 'paused',
        ownerDecisions: { pending: { id: pendingRestore.id } }
      })
      await keep.click()
      await expect(card).toBeHidden({ timeout: 30_000 })
      expect(await answers()).toBe(1)
      expect((await readLoop()).ownerDecisions?.last).toMatchObject({
        id: pendingRestore.id,
        state: 'declined'
      })
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
