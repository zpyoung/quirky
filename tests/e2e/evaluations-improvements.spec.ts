import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RecordedStore } from '../../plugins/evaluations/src/experiments/attempt-recording'
import { advanceAnalysis } from '../../plugins/evaluations/src/proposals/analysis-run'
import { lookForPatterns } from '../../plugins/evaluations/src/proposals/pattern-analysis'
import { PATTERNS } from '../../plugins/evaluations/src/proposals/pattern-detectors'
import {
  failed,
  observation,
  signal,
  snapshotOf
} from '../../plugins/evaluations/src/proposals/proposal-fixtures'
import type { RunObservation } from '../../plugins/evaluations/src/proposals/run-observation'
import { TRACE_PATTERNS } from '../../plugins/evaluations/src/proposals/trace-observations'
import {
  EVALUATIONS,
  evaluationsDirectory,
  openEvaluationsPanel
} from './helpers/evaluations-panel'
import { withStoredEvaluations } from './helpers/evaluations-started-change'
import { expect, test } from './helpers/quirky-app'

const PROJECT = 'folder:evaluations-improvements'
const COHORT = { projectKey: PROJECT, taskClass: 'review', risk: 'low' }

/**
 * Fully observed controlled runs: every run carries a signal for every pattern, so coverage is
 * complete in the one cohort. Twelve failed runs carry every pipeline pattern present and
 * answered their trace signals by retrying; forty clean runs carry pipeline patterns absent
 * and answered by gathering context first, two of them contrary failures.
 */
function seededObservations(): RunObservation[] {
  const every = (pipelinePresence: 'present' | 'absent', intervention: string) =>
    [...PATTERNS, ...TRACE_PATTERNS].map((pattern) =>
      pattern.id.startsWith('trace-')
        ? signal('present', { pattern, intervention })
        : signal(pipelinePresence, { pattern })
    )
  return [
    ...Array.from({ length: 12 }, (_, index) =>
      observation(`missed-${index}`, {
        cohort: COHORT,
        signals: every('present', 'retry'),
        outcome: failed
      })
    ),
    ...Array.from({ length: 40 }, (_, index) =>
      observation(`clean-${index}`, {
        cohort: COHORT,
        signals: every('absent', 'research'),
        ...(index < 2 ? { outcome: failed } : {})
      })
    )
  ]
}

function seedFindings({ records }: RecordedStore): void {
  const observed = snapshotOf(seededObservations(), {
    sources: [
      { id: 'runs', coverage: 'complete' },
      { id: 'pi-bolt.traces', coverage: 'complete' }
    ]
  })
  const looked = lookForPatterns(
    records,
    PROJECT,
    observed,
    {
      trigger: 'manual',
      requestedBy: { kind: 'user', id: 'owner' },
      window: { from: 0, to: 5_000 }
    },
    10_000
  )
  if (!looked.ok) {
    throw new Error(looked.reasons[0].code)
  }
  advanceAnalysis(records, looked.key, { now: () => 10_000, deadline: Infinity })
}

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [EVALUATIONS]: [PROJECT] })
  }
})

test('shows the new hypotheses and answer labels in Improvements', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(600000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-improvements-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const panel = await openEvaluationsPanel(page, electronApp, base)
  const { frame, press, captureThemes } = panel
  const findingsRegion = () => frame.getByRole('region', { name: 'What was found', exact: true })
  const headingTexts = () => findingsRegion().locator('h3')
  const nextButton = () => frame.getByRole('button', { name: 'Next', exact: true })
  const previousButton = () => frame.getByRole('button', { name: 'Previous', exact: true })

  /** Identity of the findings page on screen: its first section in full, plus the heading count. */
  const pageIdentity = async (): Promise<string> => {
    const firstSection = findingsRegion().locator('section').first()
    return `${await headingTexts().count()}|${await firstSection.innerText()}`
  }

  /** Waits until the findings page has actually rendered its sections. */
  const settleFindingsPage = async (): Promise<string> => {
    await expect(findingsRegion()).toBeVisible()
    await expect.poll(async () => headingTexts().count(), { timeout: 30000 }).toBeGreaterThan(0)
    return pageIdentity()
  }

  /** Turns one page, waiting until the page identity is a different page before returning. */
  const turnPage = async (direction: 'Next' | 'Previous', identity: string): Promise<string> => {
    await press(direction)
    await expect.poll(() => pageIdentity(), { timeout: 30000 }).not.toBe(identity)
    return pageIdentity()
  }

  /**
   * Finds one named section independently: reset to the first page, then walk forwards over
   * settled pages only. Next is pressed only when visible on the settled page, the last page
   * stops the walk, and an absent target fails by name.
   */
  const showRegion = async (name: string, sectionText?: string) => {
    const section =
      sectionText === undefined
        ? frame.getByRole('region', { name, exact: true })
        : frame.locator(`section[aria-label="${name}"]`, { hasText: sectionText })
    let identity = await settleFindingsPage()
    while (await previousButton().isVisible()) {
      identity = await turnPage('Previous', identity)
    }
    for (;;) {
      if ((await section.count()) > 0) {
        return section.first()
      }
      if (!(await nextButton().isVisible())) {
        throw new Error(`finding_missing: ${name}`)
      }
      identity = await turnPage('Next', identity)
    }
  }

  try {
    await withStoredEvaluations(await evaluationsDirectory(electronApp), PROJECT, (store) =>
      seedFindings(store)
    )
    await press('Improvements')

    const wasted = await showRegion('A review round judged the same work again, unchanged')
    await expect(wasted).toBeVisible()
    await expect(wasted).toContainText('Confirmed')
    await expect(wasted).toContainText('Seen in 12 of 52 issues')
    await expect(wasted.getByRole('button', { name: 'Draft a change' })).toBeVisible()

    const delivered = await showRegion('Delivered while its last checks still failed')
    await expect(delivered).toBeVisible()
    await expect(delivered).toContainText('Confirmed')
    await expect(delivered).toContainText('Seen in 12 of 52 issues')

    const answered = await showRegion(
      'trace-repeated-check-failure',
      'Issues that answered by gathering more context first instead'
    )
    await expect(answered).toBeVisible()
    await expect(answered).toContainText('Confirmed')
    await expect(answered).toContainText('Issues that answered by retrying at once')
    await expect(answered).toContainText(
      'Issues that answered by gathering more context first instead'
    )
    await expect(answered).not.toContainText('resetting the context instead')

    await captureThemes('improvements-hypotheses', wasted, ['Improvements', 'Next'])
  } finally {
    await panel.close()
  }
})
