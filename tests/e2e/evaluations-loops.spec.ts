/**
 * Evaluations › Outcomes › Loops in the built app: a real loop in a folder workspace, with the
 * plugin off for its second half and across a restart, and two setups with enough loops to compare.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { SHOP, storeComparedLoops } from './helpers/evaluations-compared-loops'
import {
  EVALUATIONS,
  evaluationsDirectory,
  installEvaluations,
  openEvaluationsPanel,
  openInstalledEvaluations
} from './helpers/evaluations-panel'
import { smallCase } from '../../plugins/evaluations/src/contracts/dataset-fixture'
import { withStoredEvaluations } from './helpers/evaluations-started-change'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { listedPlugin } from './helpers/plugin-approval'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady } from './helpers/store'

type Panel = Awaited<ReturnType<typeof openInstalledEvaluations>>

const LOOPS = ['Outcomes', 'Show loops']
const agent = createMeasuredLoopAgent([{ 'notes.txt': 'started\n' }, { 'done.txt': 'yes\n' }])
test.afterAll(() => agent.remove())

/** Registers `folderPath` as a folder workspace, opens it and returns its key. */
async function openFolderWorkspace(page: Page, folderPath: string): Promise<string> {
  const created = await page.evaluate(
    (parentPath) =>
      window.api.runtime.call({
        method: 'projectGroup.create',
        params: { name: 'Notes', parentPath, createdFrom: 'folder-scan' }
      }),
    folderPath
  )
  const { group } = z
    .object({ result: z.object({ group: z.object({ id: z.string() }) }) })
    .parse(created).result
  return page.evaluate(
    async ({ projectGroupId, folderPath }) => {
      const store = window.__store?.getState()
      await store?.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
      const folder = await store?.createFolderWorkspace(
        { projectGroupId, name: 'Notes', folderPath },
        { runtimeEnvironmentId: null }
      )
      if (!store || !folder) {
        throw new Error('Could not register the folder workspace')
      }
      store.setActiveFolderWorkspace(folder.id)
      return `folder:${folder.id}`
    },
    { projectGroupId: group.id, folderPath }
  )
}

const startLoop = (page: Page, worktreeId: string): Promise<string> =>
  page.evaluate(
    async (worktreeId) =>
      (
        await window.api.loops.create({
          worktreeId,
          name: 'Finish the notes',
          agent: 'claude',
          preset: 'until-done',
          config: {
            promptSource: { kind: 'repeat', body: 'Finish the notes.' },
            pacing: { kind: 'on-idle' },
            sessionPolicy: 'fresh',
            done: {},
            caps: { maxIterations: 4 },
            noProgress: false,
            checkpointCommits: false,
            askBeforeNext: true,
            resumeAtLimitReset: false,
            adaptive: {
              version: 1,
              evidenceScope: 'loop',
              objective: {
                kind: 'complete',
                signals: [
                  {
                    id: 'done',
                    required: true,
                    runWhen: 'every-iteration',
                    probe: { kind: 'command', command: 'cat done.txt', timeoutSeconds: 30 }
                  }
                ]
              }
            }
          }
        })
      ).id,
    worktreeId
  )

async function turnPlugin(page: Page, enabled: boolean): Promise<void> {
  await page.evaluate((args) => window.api.plugins.setEnabled(args), {
    pluginKey: EVALUATIONS,
    enabled
  })
  const status = expect.poll(async () => (await listedPlugin(page, EVALUATIONS))?.status, {
    timeout: 15000
  })
  await (enabled ? status.not : status).toBe('disabled')
}

/** Presses the way to the loops, and returns their rows. */
async function showLoops({ press, region }: Panel) {
  for (const step of LOOPS) {
    await press(step)
  }
  return region('Loops').locator('tbody tr')
}

const readNow = ({ frame }: Panel): Promise<void> =>
  frame.locator('[data-focus="read-now"]').dispatchEvent('click')

test('shows a real loop once, though the plugin was off for half of it and the app restarted', async ({
  registerPostElectronShutdownCleanup
}, testInfo) => {
  test.setTimeout(600000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-loops-'))
  const folderPath = await realpath(await mkdtemp(join(tmpdir(), 'evaluations-loop-folder-')))
  registerPostElectronShutdownCleanup(async () => {
    await rm(base, { recursive: true, force: true })
    await rm(folderPath, { recursive: true, force: true })
  })
  const session = createRestartSession(testInfo, { PATH: agent.searchPath })
  let app: ElectronApplication | undefined
  try {
    const first = await session.launch()
    app = first.app
    await waitForSessionReady(first.page)
    await first.page.evaluate(
      (command) =>
        window.__store
          ?.getState()
          .updateSettingsOrThrow({ uiLanguage: 'en', agentCmdOverrides: { claude: command } }),
      agent.command
    )
    const project = await openFolderWorkspace(first.page, folderPath)
    await installEvaluations(first.page, base, [project])
    const loopId = await startLoop(first.page, project)
    const loopIn = (page: Page) =>
      page.evaluate(async (id) => {
        const { state, iterationsCompleted } = await window.api.loops.get(id)
        return { state, iterationsCompleted }
      }, loopId)
    await expect
      .poll(() => loopIn(first.page), { timeout: 180000 })
      .toEqual({ state: 'paused', iterationsCompleted: 1 })

    const early = await openInstalledEvaluations(first.page, app)
    await early.press('Outcomes')
    await early.press('Start following outcomes')
    await expect(early.region('Success rule')).toContainText('Outcomes are being followed.')
    const open = await showLoops(early)
    await readNow(early)
    await expect(open).toHaveCount(1, { timeout: 30000 })
    await expect(open).toContainText('Not finished')
    await early.close()

    await turnPlugin(first.page, false)
    await session.close(app)
    app = undefined
    const second = await session.launch()
    app = second.app
    const { page } = second
    await waitForSessionReady(page)
    expect((await listedPlugin(page, EVALUATIONS))?.status).toBe('disabled')
    await page.evaluate((id) => window.api.loops.resume(id), loopId)
    await expect
      .poll(() => loopIn(page), { timeout: 180000 })
      .toEqual({ state: 'completed', iterationsCompleted: 2 })

    await turnPlugin(page, true)
    const panel = await openInstalledEvaluations(page, app)
    const { frame, press, region, captureThemes } = panel
    const rows = await showLoops(panel)
    await readNow(panel)
    await expect(rows).toContainText('Finished and checked', { timeout: 30000 })
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Outcome unknown: no linked issue')
    // the page before it has a Loops section too, without the list
    const list = region('Loops').filter({ has: page.locator('tbody') })
    await captureThemes('loops', list, LOOPS)

    const started = await rows.getByRole('button').innerText()
    await press(started)
    const loop = region('Loop')
    await expect(loop).toContainText('Iterations2')
    await frame.getByLabel('Issue ID').fill('NOTES-1')
    await frame.getByLabel('Why? Kept in the history').fill('This loop finished the notes.')
    await press('Link to the issue')
    // the linked issue answers now, no longer the loop with its "Outcome unknown: …"
    await expect(loop.getByText('Unknown: no delivery seen', { exact: true })).toBeVisible()
    await captureThemes('loop', loop, [...LOOPS, started])

    await press('NOTES-1')
    await frame.getByLabel('What did you see?').fill('The notes are in use.')
    await frame.getByLabel('Event', { exact: true }).selectOption('delivered')
    await press('Record this')
    const outcome = region('Outcome')
    await expect(outcome).toContainText('Pending: the window is still open')
    await panel.capture('loop-issue')
    await expect(await showLoops(panel)).toContainText('Pending: the window is still open')
    await panel.close()
  } finally {
    await session.dispose(app)
  }
})

test.describe('with enough loops', () => {
  test.use({
    quirkyAppExtraEnv: {
      QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [EVALUATIONS]: [SHOP] })
    }
  })

  test('puts two setups side by side, and says that this proves no reason', async ({
    quirkyPage: page,
    electronApp,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    const base = await mkdtemp(join(tmpdir(), 'evaluations-compared-loops-'))
    registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
    const panel = await openEvaluationsPanel(page, electronApp, base)
    try {
      storeComparedLoops(await evaluationsDirectory(electronApp))
      const rows = await showLoops(panel)
      await expect(rows).toHaveCount(25)
      const compared = panel.region('Comparison')
      await expect(compared).toContainText(
        'More loops held up with: Until done · As soon as the agent is idle · New session each iteration'
      )
      await expect(compared).toContainText('That doesn’t prove that it is the reason.')
      await expect(compared.locator('tbody tr')).toHaveCount(4)
      await panel.captureThemes('loops-compared', compared, LOOPS)
      // the loop other agents also worked on opens with its critic, race and waits
      const attributedRow = rows.filter({ hasText: 'codex' })
      const attributedStarted = await attributedRow.getByRole('button').innerText()
      await attributedRow.getByRole('button').first().click()
      const detail = panel.region('Loop')
      await expect(detail).toContainText('Other agents also worked')
      await expect(detail).toContainText('Critic')
      await expect(detail).toContainText('claude · opus')
      await expect(detail).toContainText('1 applied')
      await expect(detail).toContainText('Waits for usage limits')
      await expect(detail).toContainText('without a known answer time')
      await panel.captureThemes('loop-attributed', detail, [...LOOPS, attributedStarted])
    } finally {
      await panel.close()
    }
  })

  test('offers no recommendation while the evidence is unqualified', async ({
    quirkyPage: page,
    electronApp,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    const base = await mkdtemp(join(tmpdir(), 'evaluations-loops-unqualified-'))
    registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
    const panel = await openEvaluationsPanel(page, electronApp, base)
    try {
      const rows = await showLoops(panel)
      await expect(rows).toHaveCount(0)
      const compared = panel.region('Comparison')
      await expect(compared).toContainText('Not enough loops to compare (0 of 20)')
      await expect(compared.locator('[data-focus^="recommend"]')).toHaveCount(0)
    } finally {
      await panel.close()
    }
  })

  test('requests an inactive recommendation per cohort, then withdraws only that cohort', async ({
    quirkyPage: page,
    electronApp,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    const base = await mkdtemp(join(tmpdir(), 'evaluations-loops-recommendation-'))
    registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
    const panel = await openEvaluationsPanel(page, electronApp, base)
    try {
      storeComparedLoops(await evaluationsDirectory(electronApp))
      const rows = await showLoops(panel)
      await expect(rows).toHaveCount(25)
      const compared = panel.region('Comparison')
      await expect(compared).toContainText('More loops held up with:')
      const bugFixGroup = compared.locator('section').filter({ hasText: 'Bug fix' })
      const featureGroup = compared.locator('section').filter({ hasText: 'Feature' })
      await bugFixGroup.getByRole('button', { name: 'Request a recommendation' }).click()
      const recommendation = panel.region('Setup recommendation')
      await expect(recommendation).toContainText(
        'Inactive. Nothing was changed or started, and your current setup stays as it is.'
      )
      await expect(recommendation).toContainText(
        '20 held up, 0 failed, 0 unknown and 0 left out, of 20 loops.'
      )
      await expect(recommendation).toContainText('isn’t a pipeline configuration')
      await expect(recommendation.locator('section')).toHaveCount(1)
      await featureGroup.getByRole('button', { name: 'Request a recommendation' }).click()
      await expect(recommendation.locator('section')).toHaveCount(2)
      await expect(recommendation).toContainText('Bug fix')
      await expect(recommendation).toContainText('Feature')
      const withdrawButtons = recommendation.locator('[data-focus^="withdraw:"]')
      await expect(withdrawButtons).toHaveCount(2)
      const firstId = await withdrawButtons.first().getAttribute('data-focus')
      const secondId = await withdrawButtons.nth(1).getAttribute('data-focus')
      expect(firstId).not.toBe(secondId)
      const firstLabel = await recommendation.locator('section').first().getAttribute('aria-label')
      const secondLabel = await recommendation.locator('section').nth(1).getAttribute('aria-label')
      expect(firstLabel).not.toBe(secondLabel)
      await panel.captureThemes('loops-recommendation', recommendation, LOOPS)
      const bugFixCard = recommendation.locator('section').filter({ hasText: 'Bug fix' })
      await bugFixCard.getByRole('button', { name: 'Withdraw this setup' }).click()
      await expect(recommendation.locator('section')).toHaveCount(1)
      await expect(recommendation).toContainText('Feature')
      await expect(recommendation).not.toContainText('Bug fix')
    } finally {
      await panel.close()
    }
  })

  test('pins a candidate and runs its paired shadow check by hand', async ({
    quirkyPage: page,
    electronApp,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(600000)
    const base = await mkdtemp(join(tmpdir(), 'evaluations-loops-paired-'))
    registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
    const panel = await openEvaluationsPanel(page, electronApp, base)
    // Exactly one close owns whichever panel is current: the mid-test close
    // hands ownership to the reopened panel, never a second close of the old.
    let current: Panel | null = panel
    try {
      storeComparedLoops(await evaluationsDirectory(electronApp))
      let defectKey = ''
      await withStoredEvaluations(await evaluationsDirectory(electronApp), SHOP, (store, admit) => {
        for (const label of ['defect', 'clean-control'] as const) {
          const value = smallCase('fixone', label, 7)
          const admitted = admit({
            ...value,
            facts: {
              ...value.facts,
              taskClass: 'bug-fix',
              risk: 'low',
              answersPublishedAt: 'https://example.com/answers'
            }
          })
          if (label === 'defect') {
            defectKey = admitted
          }
        }
        store.datasets.partitions.freeze({ fixone: 'validation' }, 'owner')
      })
      // The app itself reads the seeded freeze back: exact case identity and
      // cohort are verified in-app before any pin is attempted.
      await panel.press('Datasets')
      await expect(panel.region('Partitions')).toContainText('Freeze 1', { timeout: 30000 })
      await panel.press('Outcomes')
      const rows = await showLoops(panel)
      await expect(rows).toHaveCount(25)
      const compared = panel.region('Comparison')
      await compared
        .locator('section')
        .filter({ hasText: 'Bug fix' })
        .getByRole('button', { name: 'Request a recommendation' })
        .click()
      const recommendation = panel.region('Setup recommendation')
      await expect(recommendation).toContainText('Inactive. Nothing was changed or started')
      const { frame } = panel
      await frame.getByLabel('Max cost per attempt, USD').fill('5')
      await frame.getByLabel('Max minutes per attempt').fill('60')
      await frame.getByLabel('Max repairs per attempt').fill('0')
      await frame.getByLabel('Minimum independent units').fill('1')
      await frame.getByLabel('Approval reference').fill('owner-review-e2e')
      await frame.getByLabel('Approval valid for, days').fill('30')
      await recommendation.getByRole('button', { name: 'Pin for shadow check' }).click()
      await expect(frame.locator('#status-line')).toHaveText('Done.', { timeout: 30000 })
      const candidate = panel.region('Offline shadow check')
      await expect(candidate).toContainText('Inactive. This pins the setup')
      await expect(candidate).toContainText('owner-stated and not enforced')
      await expect(candidate).toContainText('Validation cases only')
      await expect(candidate).not.toContainText('measured holdout')
      await candidate.getByRole('button', { name: 'Start paired run' }).click()
      const paired = panel.region('Paired shadow run')
      await expect(paired).toContainText('Current setup')
      await expect(paired).toContainText('Candidate setup')
      await expect(candidate.getByRole('button', { name: 'Start paired run' })).toHaveCount(0)
      await paired.getByRole('button', { name: 'Open next attempt' }).click()
      const abandonButtons = paired.getByRole('button', { name: 'Abandon folder' })
      await expect(abandonButtons).toHaveCount(4, { timeout: 60000 })
      for (let index = 0; index < 4; index += 1) {
        const row = abandonButtons.nth(0).locator('xpath=ancestor::section[1]')
        const identity = (await row.getAttribute('aria-label')) ?? ''
        const [arm, caseKey] = identity.split(' ')
        const path = (await row.locator('[data-folder-path]').innerText()).trim()
        if (!path || !arm || !caseKey) {
          throw new Error(`no folder identity in row: ${identity}`)
        }
        const right = arm === 'candidate' || caseKey !== defectKey
        writeFileSync(join(path, 'answer.js'), `export const fixone = () => ${right ? 7 : 8}\n`)
        await row.getByLabel('How did it end?').selectOption('answered')
        if (arm === 'candidate') {
          await row.getByLabel('It ran in a new session').check()
        }
        await row.getByRole('button', { name: 'Take attempt from folder' }).click()
        await expect(abandonButtons).toHaveCount(3 - index, { timeout: 60000 })
      }
      await paired.getByRole('button', { name: 'Run hidden checks' }).click()
      await expect(frame.locator('#status-line')).toHaveText('Done.', { timeout: 120000 })
      await paired.getByRole('button', { name: 'Derive comparison' }).click()
      await expect(paired).toContainText('candidate passed 2, current setup passed 1, omitted 0', {
        timeout: 120000
      })
      // Completed runs offer no new work and no cleanup: Open, Score and Derive
      // are gone, and Abandon this run never leaks into the intact completed
      // state. Re-deriving stays covered by the real command test instead.
      await expect(paired.getByRole('button', { name: 'Open next attempt' })).toHaveCount(0)
      await expect(paired.getByRole('button', { name: 'Run hidden checks' })).toHaveCount(0)
      await expect(paired.getByRole('button', { name: 'Derive comparison' })).toHaveCount(0)
      await expect(paired.getByRole('button', { name: 'Abandon this run' })).toHaveCount(0)
      await expect(paired).toContainText('candidate passed 2, current setup passed 1, omitted 0')
      await panel.captureThemes('loops-paired', paired, LOOPS)
      await panel.close()
      current = null
      current = await openInstalledEvaluations(page, electronApp)
      await showLoops(current)
      await expect(current.region('Paired shadow run')).toContainText(
        'candidate passed 2, current setup passed 1, omitted 0',
        { timeout: 60000 }
      )
    } finally {
      if (current !== null) {
        await current.close()
      }
    }
  })
})
