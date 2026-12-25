import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Locator } from '@stablyai/playwright-test'
import {
  draftFile,
  searchFile,
  setup
} from '../../plugins/evaluations/src/search/manual-search.fixture'
import { profileDataDirectory } from '../../src/main/plugins/plugin-project-scopes'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { EVALUATIONS, openEvaluationsPanel, stateAttempt } from './helpers/evaluations-panel'
import {
  addDevelopmentCases,
  draftChange,
  startApprovedChange,
  withStoredEvaluations
} from './helpers/evaluations-started-change'
import { expect, test } from './helpers/quirky-app'

const PROJECT = 'folder:evaluations-searches'
const FAMILIES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']
/** Each family, and the one case that is right. */
const ATTEMPTS = FAMILIES.length + 1

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [EVALUATIONS]: [PROJECT] })
  }
})

async function pluginDirectory(electronApp: ElectronApplication): Promise<string> {
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  return profileDataDirectory(
    getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userData),
    EVALUATIONS
  )
}

test('looks for a better setup by hand, from a search file to a frozen shortlist', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(600000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-searches-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const panel = await openEvaluationsPanel(page, electronApp, base)
  const { frame, region, press, capture } = panel
  const file = searchFile()
  const captureThemes = (name: string, from: Locator, path: string[]) =>
    panel.captureThemes(name, from, ['Experiments', 'Searches', ...path])
  const attempts = frame.getByRole('region', { name: /^Attempt \d+: / })

  /** Solves every case, and says that each attempt cost `cost`. */
  const workInFolders = async (cost: string) => {
    const solution = FAMILIES.map((family) => `export const ${family} = () => 1\n`).join('')
    for (const attempt of await attempts.all()) {
      await writeFile(join(await attempt.locator('.identifier').innerText(), 'answer.js'), solution)
      await stateAttempt(attempt, {
        cost,
        environment: file.environment,
        providers: file.providers
      })
    }
    await press('Take results')
  }

  try {
    await withStoredEvaluations(await pluginDirectory(electronApp), PROJECT, (store, admit) =>
      addDevelopmentCases(store, admit, FAMILIES)
    )
    await press('Experiments')
    await press('Searches')
    await expect(frame.getByText('No searches yet.')).toBeVisible()
    await panel.chooseFile('New search…', file)
    const planned = region('Not started yet')
    await expect(planned).toContainText(`Attempts per setup${ATTEMPTS}`)
    await captureThemes('search-plan', planned, [file.name])

    await press('Start search')
    await expect(frame.getByText('Trying your current setup: In use')).toBeVisible({
      timeout: 60000
    })
    await captureThemes('search-running', region('Progress'), [file.name])
    await press('Open folders')
    await expect(attempts).toHaveCount(ATTEMPTS, { timeout: 60000 })
    await captureThemes('search-folders', attempts.first(), [file.name, 'Show folders'])
    await workInFolders('0.40')
    // Quirky leaves time between two looks at an attempt, so this takes about half a minute.
    const brief = region('Next brief')
    await expect(brief).toContainText('Only development cases are shown', { timeout: 180000 })
    await captureThemes('search-brief', brief, [file.name])

    await panel.chooseFile('Add a draft…', draftFile('Only the diff', setup('Read the diff.')))
    await expect(frame.getByText('Trying the draft: Only the diff')).toBeVisible({ timeout: 60000 })
    await press('Open folders')
    await expect(attempts).toHaveCount(ATTEMPTS, { timeout: 60000 })
    await workInFolders('0.05')
    const best = region('Best so far')
    await expect(best).toContainText('Only the diff', { timeout: 180000 })
    await expect(best).toContainText('Cost of draftingNot measured')

    const cheat = draftFile('Edits the scoring', setup('Read the diff.', 0))
    await panel.chooseFile('Add a draft…', cheat)
    await expect(frame.getByText('A protected path was changed.').first()).toBeVisible({
      timeout: 60000
    })
    await captureThemes('search-best', best, [file.name])

    await press('Stop search')
    await expect(frame.getByText('Stop this search?')).toBeVisible()
    await capture('search-stop')
    await press('Stop search')
    const shortlist = region('Shortlist')
    await expect(shortlist).toContainText('Only the diff')
    await press('Freeze the shortlist')
    await expect(shortlist).toContainText('Frozen:')
    await captureThemes('search-shortlist', shortlist, [file.name])
    await press('Back to Searches')
    const listed = frame.getByRole('row').filter({ hasText: file.name })
    await expect(listed).toContainText('Shortlist frozen')
    await captureThemes('searches', listed, [])
  } finally {
    await panel.close()
  }
})

test('shows what was found in finished work, and the change that someone tries', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(420000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-improvements-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const panel = await openEvaluationsPanel(page, electronApp, base)
  const { frame, region, press, captureThemes } = panel
  const pattern = 'The same check fails again'

  try {
    await press('Improvements')
    await expect(frame.getByText('First set a success rule under Outcomes.')).toBeVisible()
    await press('Outcomes')
    await press('Start following outcomes')
    await expect(region('Success rule')).toContainText('Outcomes are being followed.')
    await press('Improvements')
    await expect(frame.getByText('Nothing has been looked at yet.')).toBeVisible()
    await press('Look for patterns')
    await expect(frame.getByText('Nothing was found to compare in this time.')).toBeVisible()
    await captureThemes('improvements-empty', region('Improvements'), ['Improvements'])

    await withStoredEvaluations(
      await pluginDirectory(electronApp),
      PROJECT,
      async (store, admit) => {
        const families = Array.from({ length: 20 }, (_, index) => `family${index}`)
        addDevelopmentCases(store, admit, families)
        await draftChange(store)
      }
    )
    await press('Improvements')
    const finding = region(pattern)
    await expect(finding).toContainText('Confirmed')
    await expect(finding).toContainText('Seen in 12 of 52 issues. Unknown for 0.')
    await expect(finding).toContainText('Kind of taskReviewRiskLow')
    await captureThemes('improvements', finding, ['Improvements'])
    await captureThemes('improvement-draft', frame.getByLabel('Last day of the search'), [
      'Improvements',
      'Draft a change'
    ])

    await press(pattern)
    await press('Ask for approval')
    const approve = frame.getByRole('button', { name: 'Approve up to $40.00', exact: true })
    await expect(approve).toBeVisible()
    await captureThemes('improvement-approval', approve, ['Improvements', pattern])
    await press('Approve up to $40.00')
    await expect(frame.getByText('Approved up to $40.00')).toBeVisible()

    await withStoredEvaluations(await pluginDirectory(electronApp), PROJECT, startApprovedChange)
    await press('Improvements')
    await press(pattern)
    await expect(region('The draft')).toContainText('Searching for a better setup')
    await captureThemes('improvement-change', region('Work'), ['Improvements', pattern])
    await press('Search for a better setup')
    await expect(frame.getByText('Trying your current setup: feature 1')).toBeVisible()
    await expect(region('Goal')).toContainText('Protected')
  } finally {
    await panel.close()
  }
})
