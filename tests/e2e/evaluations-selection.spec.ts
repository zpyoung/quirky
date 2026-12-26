import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator } from '@stablyai/playwright-test'
import { canonicalDigest } from '../../plugins/evaluations/src/evidence/canonical-digest'
import { configurationDigest } from '../../plugins/evaluations/src/evidence/evidence-records'
import { searchFile } from '../../plugins/evaluations/src/search/manual-search.fixture'
import {
  EVALUATIONS,
  evaluationsDirectory,
  freezeBuiltInFamily,
  openEvaluationsPanel
} from './helpers/evaluations-panel'
import { addDevelopmentCases, withStoredEvaluations } from './helpers/evaluations-started-change'
import { expect, test } from './helpers/quirky-app'

const PROJECT = 'folder:evaluations-selection'
const FAMILY = 'issue-1012-stale-completion'
const FAMILIES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [EVALUATIONS]: [PROJECT] })
  }
})

const digest = (name: string): string => canonicalDigest('e2e-selection', name)
const revision = (id: string) => ({ id, revision: 1, digest: digest(id) })
const prior = {
  id: 'current',
  configuration: { definition: revision('current-def'), contextPolicy: null },
  parentDigest: digest('prior-parent'),
  capabilities: [] as string[]
}
const candidate = {
  id: 'short',
  configuration: { definition: revision('short-def'), contextPolicy: null },
  parentDigest: configurationDigest(prior.configuration),
  capabilities: [] as string[]
}
const rule = {
  format: 'quirky.selection-rule',
  version: 1,
  ruleId: 'rule-e2e',
  name: 'Ordinary bug fixes',
  author: { kind: 'agent', id: 'proposer' },
  cohort: { projectKey: PROJECT, taskClass: 'bug-fix', risk: 'low' },
  requiredSignals: [],
  default: { candidate: prior, scoring: revision('scoring'), model: 'model-default' },
  targets: [{ candidate, scoring: revision('scoring'), model: 'model-short' }],
  eligibility: {
    minimumUnits: 1,
    followUpMs: 1,
    expiresAt: Date.now() + 86_400_000,
    requiredConstraints: [],
    floors: []
  },
  preference: 'lowest-cost',
  qualityMetricId: null,
  approver: {
    actor: { kind: 'user', id: 'trusted-local:desktop' },
    decisionId: 'review-e2e',
    decidedAt: Date.now() - 60_000,
    expiresAt: Date.now() + 86_400_000
  }
}

test('recommends only, from a stored rule, with the approved default as fallback', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(600000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-selection-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const panel = await openEvaluationsPanel(page, electronApp, base)
  const { frame, region, press, capture } = panel
  const captureThemes = (name: string, from: Locator, path: string[]) =>
    panel.captureThemes(name, from, ['Experiments', ...path])

  try {
    await press('Datasets')
    await press('Add the built-in cases')
    await freezeBuiltInFamily(panel, FAMILY)
    await press('Experiments')
    await press('Try the sample')
    await expect(frame.getByText('Simulated sample. Not evidence.')).toBeVisible()

    // From the sample's own page its trade-offs open the frontier detail, where the
    // simulated evidence and its reason are shown and no candidate can be named.
    await press('Trade-offs')
    const tradeoffs = region('Trade-offs')
    await expect(tradeoffs).toBeVisible()
    await expect(tradeoffs).toContainText('Simulated. Not evidence.')
    await expect(tradeoffs).toContainText('Development cases can’t choose a candidate.')
    await expect(frame.getByRole('button', { name: 'Hand off as deployment plan…' })).toHaveCount(0)
    await panel.captureThemes('selection-sample-tradeoffs', tradeoffs, [
      'Trade-offs',
      'Review · Risk: High'
    ])
    await press('All trade-offs')
    await press('Back to experiments')

    await press('Selection')
    await expect(frame.getByText('No rules yet.')).toBeVisible()
    // A rule approved by somebody else is refused: the file's actor is never trusted.
    await panel.chooseFile('Add rule file…', {
      ...rule,
      approver: {
        actor: { kind: 'user', id: 'mallory' },
        decisionId: 'review-e2e',
        decidedAt: Date.now() - 60_000,
        expiresAt: Date.now() + 86_400_000
      }
    })
    await expect(frame.getByText('The rule’s approver isn’t you.')).toBeVisible()
    await panel.chooseFile('Add rule file…', rule)
    await expect(frame.getByText('Ordinary bug fixes')).toBeVisible()
    await frame.locator('#selection-task-class').fill('bug-fix')
    await frame.locator('#selection-risk').fill('low')
    // Off until explicitly turned on: recommending while off only falls back.
    await expect(frame.getByRole('button', { name: 'Turn on recommender' })).toBeVisible()
    await press('Recommend')
    await expect(region('Recommendation')).toContainText('The recommender is turned off.')
    await press('Turn on recommender')
    await expect(frame.getByRole('button', { name: 'Turn off recommender' })).toBeVisible()
    await press('Recommend')
    const recommendation = region('Recommendation')
    await expect(recommendation).toContainText('Approved default')
    await expect(
      frame.getByText(
        'Recommending never applies anything: live dispatch keeps its current selection.'
      )
    ).toBeVisible()
    await captureThemes('selection-recommendation', recommendation, ['Selection'])

    await press('Turn off recommender')
    await expect(frame.getByRole('button', { name: 'Turn on recommender' })).toBeVisible()
    await press('Recommend')
    await expect(region('Recommendation')).toContainText('The recommender is turned off.')
    await press('Turn on recommender')
    await expect(frame.getByRole('button', { name: 'Turn off recommender' })).toBeVisible()
    await capture('selection-settings')
  } finally {
    await panel.close()
  }
})

test('shows optimizer drafting settings on a started search, without approving anything', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(600000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-selection-search-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const panel = await openEvaluationsPanel(page, electronApp, base)
  const { frame, region, press } = panel
  const file = searchFile()
  const captureThemes = (name: string, from: Locator, path: string[]) =>
    panel.captureThemes(name, from, ['Experiments', 'Searches', ...path])

  try {
    await withStoredEvaluations(await evaluationsDirectory(electronApp), PROJECT, (store, admit) =>
      addDevelopmentCases(store, admit, FAMILIES)
    )
    await press('Experiments')
    await press('Searches')
    await expect(frame.getByText('No searches yet.')).toBeVisible()
    await panel.chooseFile('New search…', file)
    await expect(region('Not started yet')).toContainText('Attempts per setup')
    await press('Start search')
    await expect(frame.getByText('Trying your current setup: In use')).toBeVisible({
      timeout: 60000
    })
    // The settings are rendered, but nothing was approved: no chat starts in this proof.
    const optimizer = region('Optimizer drafting')
    await expect(optimizer).toBeVisible()
    await expect(optimizer).toContainText('Approving binds one agent, model and per-draft caps')
    await expect(frame.locator('#optimizer-agent')).toBeVisible()
    await expect(frame.locator('#optimizer-cost')).toBeVisible()
    await captureThemes('search-optimizer-settings', optimizer, [file.name])
  } finally {
    await panel.close()
  }
})
