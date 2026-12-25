/**
 * Two scripted agents compete on a server, each in its own copy of a git workspace, and leave two
 * results that trade off. A paired desktop starts the race, shows both against the start, and
 * applies the one a person picks. When a file changed in the meantime nothing is applied until the
 * person has seen it, and that file is never written. A race in two waves builds its second wave on
 * the best result of the first, and says so.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AdaptiveLoopConfig } from '../../src/shared/fork-loops/adaptive-objective'
import type { LoopRaceView } from '../../src/shared/fork-loops/loop-race'
import type { LoopRaceConfig } from '../../src/shared/fork-loops/loop-race-config'
import { TRADEOFF_CHECKPOINT_POLICY } from '../../src/shared/fork-loops/loop-tradeoff-setup'
import { toWebTerminalSurfaceTabId } from '../../src/shared/terminal-surface-id'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { openTab } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { startPairedLoopRun, type PairedLoopRun } from './helpers/paired-loop-host-run'
import { expect, test } from './helpers/quirky-app'

const measured = (score: number, time: number): Record<string, string> => ({
  'score.txt': `${score}\n`,
  'time.txt': `${time}\n`
})
const START = measured(50, 50)
const THOROUGH = measured(90, 40)
const QUICK = measured(60, 10)
const EDITED = '55\n'

const agent = createMeasuredLoopAgent([], { thorough: THOROUGH, quick: QUICK })
const workspaces: string[] = []
test.afterAll(() => {
  agent.remove()
  for (const workspace of workspaces) {
    rmSync(workspace, { recursive: true, force: true })
  }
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
const [thorough, quick] = (['thorough', 'quick'] as const).map((hint) => ({
  agent: 'claude' as const,
  model: null,
  effort: null,
  hint
}))
const race: LoopRaceConfig = {
  version: 1,
  approaches: [thorough, quick],
  waves: 1,
  workerMinutes: 5,
  workerCostUsd: null,
  wallMinutes: 15,
  onStall: false,
  maxRaces: 3,
  filesOnly: true
}

function contentOf(workspace: string): Record<string, string> {
  return Object.fromEntries(
    Object.keys(START).map((name) => [name, readFileSync(path.join(workspace, name), 'utf8')])
  )
}

/** A git workspace that holds the numbers every race starts from. */
function createRaceWorkspace(): string {
  const workspace = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-loop-race-')))
  workspaces.push(workspace)
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'pipe' })
  }
  git('init', '-b', 'main')
  for (const [name, content] of Object.entries(START)) {
    writeFileSync(path.join(workspace, name), content)
  }
  git('add', '.')
  git('-c', 'user.name=E2E', '-c', 'user.email=e2e@test.local', 'commit', '-m', 'init')
  return workspace
}

/** A loop on a server that waits for a person, who may start `race`. */
async function startRacingLoop(workspace: string, config: LoopRaceConfig): Promise<PairedLoopRun> {
  const run = await startPairedLoopRun(agent, workspace, {
    name: 'Racing loop',
    kind: 'git',
    adaptive,
    config: {
      caps: { maxIterations: 10 },
      askBeforeNext: true,
      checkpoints: TRADEOFF_CHECKPOINT_POLICY,
      race: config
    }
  })
  try {
    await expect.poll(async () => (await run.readLoop()).state, { timeout: 180_000 }).toBe('paused')
    return run
  } catch (error) {
    await run.host.dispose()
    throw error
  }
}

test('a person applies one of two competing results, and never loses an edit of their own', async () => {
  const testInfo = test.info()
  test.setTimeout(600_000)
  const workspace = createRaceWorkspace()
  const scoreFile = path.join(workspace, 'score.txt')
  const onDisk = (): Record<string, string> => contentOf(workspace)
  const { host, worktreeId, hostTabId, loopId } = await startRacingLoop(workspace, race)
  const readRace = async (): Promise<LoopRaceView | undefined> =>
    (await host.client.call<LoopRaceView[]>('loops:races', { loopId })).result[0]
  let client: PairedElectronClient | null = null
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const screenshotPath = (name: string): string =>
    testInfo.outputPath('appearance-screenshots', `${name}.png`)
  try {
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-competing-approaches')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const card = rail.getByRole('region', { name: 'Race', exact: true })
    const worker = (lane: number) =>
      card.getByRole('listitem', { name: `Worker ${lane}`, exact: true })

    await test.step('a race starts on request and shows both results against the start', async () => {
      const start = rail.getByRole('button', { name: 'Try competing approaches' })
      await expect(start).toBeEnabled({ timeout: 60_000 })
      await start.scrollIntoViewIfNeeded()
      await page.screenshot({ path: screenshotPath('loop-race-start') })
      await start.click()
      await expect(card.getByText(/^Two or more results are worth keeping/)).toBeVisible({
        timeout: 300_000
      })
      await expect(worker(1).getByText('50 points → 90 points · Better')).toBeVisible()
      await expect(worker(2).getByText('50 s → 10 s · Better')).toBeVisible()
      expect(onDisk()).toEqual(START)
      await worker(1).scrollIntoViewIfNeeded()
      await page.screenshot({ path: screenshotPath('loop-race-choice') })
    })

    await test.step('a file that changed meanwhile is shown and left alone', async () => {
      writeFileSync(scoreFile, EDITED)
      await worker(1).getByRole('button', { name: 'Preview and apply' }).click()
      const dialog = page.getByRole('dialog', { name: 'Apply the result of worker 1' })
      await expect(dialog.getByRole('checkbox', { name: /score\.txt/ })).toBeDisabled({
        timeout: 30_000
      })
      await expect(
        dialog.getByText("Your changes plus this result haven't been checked together.")
      ).toBeVisible()
      await page.screenshot({ path: screenshotPath('loop-race-conflict') })
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      expect(onDisk()).toEqual({ ...START, 'score.txt': EDITED })
    })

    await test.step('without that edit the picked result is applied, once', async () => {
      writeFileSync(scoreFile, START['score.txt'])
      await worker(1).getByRole('button', { name: 'Preview and apply' }).click()
      const dialog = page.getByRole('dialog', { name: 'Apply the result of worker 1' })
      await dialog.getByRole('button', { name: 'Apply 2 files' }).click()
      await expect(dialog.getByText(/^Applied the result of worker 1\./)).toBeVisible({
        timeout: 30_000
      })
      expect(onDisk()).toEqual(THOROUGH)
      await expect.poll(async () => (await readRace())?.state).toBe('applied')
      await dialog.getByRole('button', { name: 'Close' }).last().click()
    })

    await test.step('the other result can still be exported, and changes nothing', async () => {
      await worker(2).getByRole('button', { name: 'Export', exact: true }).click()
      await expect(rail.getByText(/^Exported on the loop's host: /)).toBeVisible({
        timeout: 30_000
      })
      await expect(worker(2).getByRole('button', { name: 'Preview and apply' })).toHaveCount(0)
      expect(onDisk()).toEqual(THOROUGH)
      await page.screenshot({ path: screenshotPath('loop-race-applied') })
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})

test('a second wave builds on the best result of the first, and says so', async () => {
  const testInfo = test.info()
  test.setTimeout(600_000)
  const workspace = createRaceWorkspace()
  const { host, worktreeId, hostTabId } = await startRacingLoop(workspace, {
    ...race,
    // one worker in each wave
    approaches: [quick, thorough],
    waves: 2
  })
  let client: PairedElectronClient | null = null
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  try {
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-race-waves')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const card = rail.getByRole('region', { name: 'Race', exact: true })
    const start = rail.getByRole('button', { name: 'Try competing approaches' })
    await expect(start).toBeEnabled({ timeout: 60_000 })
    await start.click()
    await expect(card.getByText(/^Two or more results are worth keeping/)).toBeVisible({
      timeout: 400_000
    })
    for (const [lane, change, origin] of [
      [1, '50 s → 10 s · Better', "Started from the loop's files"],
      [2, '50 points → 90 points · Better', 'Started from the result of worker 1']
    ] as const) {
      const worker = card.getByRole('listitem', { name: `Worker ${lane}`, exact: true })
      await expect(worker.getByText(change)).toBeVisible()
      await expect(worker.getByText(origin, { exact: true })).toBeVisible()
    }
    await card.getByRole('listitem', { name: 'Worker 2', exact: true }).scrollIntoViewIfNeeded()
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots', 'loop-race-second-wave.png')
    })
    expect(contentOf(workspace)).toEqual(START)
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
