import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RecordedStore } from '../../plugins/evaluations/src/experiments/attempt-recording'
import { advanceAnalysis } from '../../plugins/evaluations/src/proposals/analysis-run'
import { lookForPatterns } from '../../plugins/evaluations/src/proposals/pattern-analysis'
import {
  failed,
  observation,
  signal,
  snapshotOf
} from '../../plugins/evaluations/src/proposals/proposal-fixtures'
import type {
  PatternRef,
  RunObservation
} from '../../plugins/evaluations/src/proposals/run-observation'
import { TRACE_REPEATED_FAILURE } from '../../plugins/evaluations/src/proposals/trace-observations'
import {
  EVALUATIONS,
  evaluationsDirectory,
  openEvaluationsPanel
} from './helpers/evaluations-panel'
import { withStoredEvaluations } from './helpers/evaluations-started-change'
import { expect, test } from './helpers/quirky-app'

const PROJECT = 'folder:evaluations-improvements'
const COHORT = { projectKey: PROJECT, taskClass: 'review', risk: 'low' }
const WASTED_REVIEW_ROUNDS: PatternRef = { id: 'wasted-review-rounds', version: 1 }
const PR_FAILURE_RISK: PatternRef = { id: 'pr-failure-risk', version: 1 }

/** Twelve failed runs with the pattern against forty mostly good runs without it. */
function withPattern(prefix: string, pattern: PatternRef): RunObservation[] {
  return [
    ...Array.from({ length: 12 }, (_, index) =>
      observation(`${prefix}-missed-${index}`, {
        cohort: COHORT,
        signals: [signal('present', { pattern })],
        outcome: failed
      })
    ),
    ...Array.from({ length: 40 }, (_, index) =>
      observation(`${prefix}-clean-${index}`, {
        cohort: COHORT,
        signals: [signal('absent', { pattern })],
        ...(index < 2 ? { outcome: failed } : {})
      })
    )
  ]
}

/** Twelve runs answered by retrying and failing, twelve by gathering context and succeeding. */
function withAnswers(): RunObservation[] {
  const answered = (
    prefix: string,
    intervention: string,
    outcome: RunObservation['outcome'] | undefined
  ) =>
    Array.from({ length: 12 }, (_, index) =>
      observation(`${prefix}-${index}`, {
        cohort: COHORT,
        signals: [signal('present', { pattern: TRACE_REPEATED_FAILURE, intervention })],
        ...(outcome === undefined ? {} : { outcome })
      })
    )
  return [...answered('retried', 'retry', failed), ...answered('researched', 'research', undefined)]
}

function seedFindings({ records }: RecordedStore): void {
  const observed = snapshotOf(
    [
      ...withPattern('wasted', WASTED_REVIEW_ROUNDS),
      ...withPattern('prrisk', PR_FAILURE_RISK),
      ...withAnswers()
    ],
    {
      sources: [
        { id: 'runs', coverage: 'complete' },
        { id: 'pi-bolt.traces', coverage: 'complete' }
      ]
    }
  )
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
  const { frame, press, capture } = panel
  const regionNamed = (name: string) => frame.getByRole('region', { name, exact: true }).first()
  /** Findings are paged eight at a time in analysis order; the new patterns come after the first page. */
  const showRegion = async (name: string) => {
    for (let pageIndex = 0; pageIndex < 4; pageIndex += 1) {
      const found = await regionNamed(name)
        .waitFor({ state: 'attached', timeout: 8000 })
        .then(() => true)
        .catch(() => false)
      if (found) {
        return regionNamed(name)
      }
      await press('Next', { timeout: 8000 }).catch(() => undefined)
    }
    return regionNamed(name)
  }

  try {
    await withStoredEvaluations(await evaluationsDirectory(electronApp), PROJECT, (store) =>
      seedFindings(store)
    )
    await press('Improvements')

    const wasted = await showRegion('A review round judged the same work again')
    await expect(wasted).toBeVisible()
    await expect(wasted).toContainText('Confirmed')
    await expect(wasted).toContainText('Seen in 12 of 52 issues')
    await expect(wasted.getByRole('button', { name: 'Draft a change' })).toBeVisible()

    const delivered = regionNamed('Delivered while its last checks still failed')
    await expect(delivered).toBeVisible()
    await expect(delivered).toContainText('Confirmed')
    await expect(delivered).toContainText('Seen in 12 of 52 issues')

    const answered = regionNamed('trace-repeated-check-failure')
    await expect(answered).toBeVisible()
    await expect(answered).toContainText('Confirmed')
    await expect(answered).toContainText('Issues that answered by retrying at once')
    await expect(answered).toContainText(
      'Issues that answered by gathering more context first instead'
    )

    await capture('improvements-hypotheses')
  } finally {
    await panel.close()
  }
})
