/**
 * A loop on a server measures two numbers that trade off, in a folder workspace. A paired desktop
 * shows its results, records which one a person prefers with the keyboard, then previews and
 * restores that result's files. Choosing alone changes no file.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AdaptiveLoopConfig } from '../../src/shared/fork-loops/adaptive-objective'
import { TRADEOFF_CHECKPOINT_POLICY } from '../../src/shared/fork-loops/loop-tradeoff-setup'
import { toWebTerminalSurfaceTabId } from '../../src/shared/terminal-surface-id'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { openTab } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { startPairedLoopRun } from './helpers/paired-loop-host-run'
import { expect, test } from './helpers/quirky-app'

const measured = (score: number, time: number): Record<string, string> => ({
  'score.txt': `${score}\n`,
  'time.txt': `${time}\n`
})
const START = measured(50, 10)
const PREFERRED = measured(90, 30)
const LAST = measured(80, 20)

const agent = createMeasuredLoopAgent([PREFERRED, LAST])
const workspace = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-loop-results-')))
test.afterAll(() => {
  agent.remove()
  rmSync(workspace, { recursive: true, force: true })
})

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'improve',
    metric: { label: 'Quality', command: 'cat score.txt', timeoutSeconds: 30, unit: 'points' },
    direction: 'increase',
    minimumChange: 1,
    tradeoffs: {
      metrics: [
        {
          id: 'time',
          label: 'Duration',
          command: 'cat time.txt',
          timeoutSeconds: 30,
          unit: 's',
          direction: 'decrease',
          minimumChange: 1
        }
      ]
    }
  }
}

const onDisk = (): Record<string, string> =>
  Object.fromEntries(
    Object.keys(START).map((file) => [file, readFileSync(path.join(workspace, file), 'utf8')])
  )

test('a person picks between results that trade off, then restores the one they prefer', async () => {
  const testInfo = test.info()
  test.setTimeout(480_000)
  for (const [file, content] of Object.entries(START)) {
    writeFileSync(path.join(workspace, file), content)
  }
  const { host, worktreeId, hostTabId, readLoop } = await startPairedLoopRun(agent, workspace, {
    name: 'Trade-off loop',
    adaptive,
    config: {
      caps: { maxIterations: 2 },
      checkpoints: { ...TRADEOFF_CHECKPOINT_POLICY, outputs: Object.keys(START) }
    }
  })
  let client: PairedElectronClient | null = null
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const screenshotPath = (name: string): string =>
    testInfo.outputPath('appearance-screenshots', `${name}.png`)
  try {
    await expect
      .poll(async () => (await readLoop()).resultQuestion, { timeout: 180_000 })
      .toEqual({ reason: 'choice_not_authorized', options: 3 })
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-result-comparison')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const result = rail.getByRole('listitem', { name: 'Checkpoint 2', exact: true })

    await test.step('the open question shows every result with what it measured', async () => {
      await expect(
        rail.getByText('3 results each do better on something. Choose the one you prefer.')
      ).toBeVisible({ timeout: 60_000 })
      await expect(result.getByText(/^90 points/)).toBeVisible()
      await expect(result.getByText(/^30 s/)).toBeVisible()
      await result.scrollIntoViewIfNeeded()
      await page.screenshot({ path: screenshotPath('loop-results-question') })
    })

    await test.step('choosing with the keyboard answers it and changes no file', async () => {
      await result.getByRole('button', { name: 'Choose', exact: true }).focus()
      await page.keyboard.press('Enter')
      await expect(result.getByText('You chose this.')).toBeVisible({ timeout: 30_000 })
      await expect.poll(async () => (await readLoop()).resultQuestion).toBeUndefined()
      expect(onDisk()).toEqual(LAST)
      await page.screenshot({ path: screenshotPath('loop-results-chosen') })
    })

    await test.step('the preview names the files, and a restore writes only those', async () => {
      await result.getByRole('button', { name: 'Preview restore' }).click()
      const dialog = page.getByRole('dialog', { name: 'Restore checkpoint 2' })
      for (const file of Object.keys(START)) {
        await dialog.getByRole('checkbox', { name: new RegExp(file) }).check()
      }
      await page.screenshot({ path: screenshotPath('loop-results-restore-preview') })
      expect(onDisk()).toEqual(LAST)
      await dialog.getByRole('button', { name: 'Restore 2 files' }).click()
      await expect(dialog.getByText('Restored 2 files.')).toBeVisible({ timeout: 30_000 })
      expect(onDisk()).toEqual(PREFERRED)
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
