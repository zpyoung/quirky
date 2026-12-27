import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator } from '@stablyai/playwright-test'
import { canonicalDigest } from '../../plugins/evaluations/src/evidence/canonical-digest'
import { configurationDigest } from '../../plugins/evaluations/src/evidence/evidence-records'
import { STALE_COMPLETION } from '../../plugins/evaluations/src/seeds/stale-completion'
import {
  EVALUATIONS,
  freezeBuiltInFamily,
  openEvaluationsPanel,
  stateAttempt
} from './helpers/evaluations-panel'
import { expect, test } from './helpers/quirky-app'

const FAMILY = 'issue-1012-stale-completion'
const ENVIRONMENT = 'macOS 26, Node.js 24'
const MODEL = 'Model 5'
const SAMPLE = 'Sample: four changes to a Bug fix setup'
const WORK = 'Review · Risk: High'

const setup = (id: string, name: string, words: string) => ({ id, name, setup: words })
const plan = {
  format: 'quirky.recorded-experiment',
  version: 1,
  name: 'Shorter prompt',
  purpose: 'search',
  scope: 'pipeline',
  intendedChange: 'Does a shorter prompt or a cheaper model fix as many bugs for less?',
  author: { kind: 'user', id: 'owner' },
  taskClass: 'review',
  risk: 'high',
  baseline: setup('current', 'Bug fix as it is', 'Run Bug fix as it is.'),
  candidates: [
    setup('short', 'Short prompt', 'Run Bug fix with the short prompt.'),
    setup('cheap', 'Cheaper model', 'Run Bug fix with the cheaper model.')
  ],
  sharedSettings: 'The same tools and effort.',
  metrics: [
    { id: 'hidden-tests-passed', role: 'primary', tolerance: 0.1 },
    { id: 'cost', role: 'guardrail', tolerance: 100_000 }
  ],
  constraints: ['check:replacement-untouched'],
  repetitions: 1,
  minimumEvidence: { units: 20, maximumOmittedShare: 0.1 },
  limits: { costMicros: 5_000_000 },
  trialTimeoutMs: 1_800_000,
  environment: ENVIRONMENT,
  providers: MODEL,
  seed: 'evaluations-proof'
}

/** What an agent would leave in the folder. Only the cheaper model leaves the known defect. */
const ATTEMPTS = {
  'Bug fix as it is': { label: 'clean-control', cost: '0.90' },
  'Short prompt': { label: 'clean-control', cost: '0.60' },
  'Cheaper model': { label: 'defect', cost: '0.20' }
}

function solution(label: string) {
  const change = STALE_COMPLETION.find(({ facts }) => facts.label === label)?.participant.change
  const file = change?.kind === 'files' ? change.files[0] : undefined
  if (!file?.text) {
    throw new Error(`Expected a ${label} case with a changed file`)
  }
  return { path: file.path, text: file.text }
}

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [EVALUATIONS]: ['folder:evaluations-experiments']
    })
  }
})

test('compares two changes by hand, from a plan file to the trade-offs', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(420000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-experiments-'))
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
    await expect(frame.getByText('No experiments yet.')).toBeVisible()
    await press('Try the sample')
    await expect(frame.getByText('Simulated sample. Not evidence.')).toBeVisible()
    await expect(region('Test first')).toContainText('Better than the current setup')
    await expect(region('Two agents')).toContainText('Not enough evidence')
    await captureThemes('experiment-sample', frame.getByRole('heading', { name: SAMPLE }), [SAMPLE])
    await press('Back to Experiments')

    await panel.chooseFile('New experiment…', plan)
    await expect(region('Not approved yet')).toContainText('Attempts6')
    await captureThemes('experiment-plan', region('Not approved yet'), [plan.name])
    await press('Approve plan')
    await expect(frame.getByText('Waiting for 6 attempts')).toBeVisible()
    // Measured mode stays off on a host that cannot prove containment: binding is refused
    // with the missing guarantees named, and the recorded lane below is untouched.
    const measured = region('Trials run by agents')
    await expect(measured).toBeVisible()
    await press('Bind agents to this experiment')
    await expect(measured).toContainText("This agent's writes are not confined to its workspace.")
    await expect(measured).toContainText('cannot reach files outside its workspace')
    await expect(frame.getByText('Waiting for 6 attempts')).toBeVisible()
    await press('Open folders')
    const attempts = frame.getByRole('region', { name: /^Attempt \d+: / })
    await expect(attempts).toHaveCount(6, { timeout: 60000 })
    await captureThemes('experiment-folders', attempts.first(), [plan.name, 'Show folders'])

    // An attempt that is given up can have cost money too.
    const closing = attempts.first().getByRole('button', { name: 'Close folder', exact: true })
    await closing.dispatchEvent('click')
    const cost = frame.getByLabel('What did it cost so far, in US dollars?')
    await expect(cost).toBeVisible()
    await cost.evaluate((element) => element.scrollIntoView())
    await capture('experiment-closing-folder')
    await cost.fill('0.30')
    await closing.dispatchEvent('click')
    await expect(attempts).toHaveCount(5)
    await press('Open folders')
    await expect(attempts).toHaveCount(6, { timeout: 60000 })

    for (const [name, { label, cost }] of Object.entries(ATTEMPTS)) {
      const own = frame.getByRole('region', { name: new RegExp(`^Attempt \\d+: ${name}$`) })
      await expect(own).toHaveCount(2)
      for (const attempt of await own.all()) {
        const { path, text } = solution(label)
        const directory = await attempt.locator('.identifier').innerText()
        await writeFile(join(directory, path), text)
        await stateAttempt(attempt, { cost, environment: ENVIRONMENT, providers: MODEL })
      }
    }
    await attempts.first().evaluate((element) => element.scrollIntoView())
    await capture('experiment-statement')
    await press('Take results')
    await expect(frame.getByText('Results taken: 6 of 6')).toBeVisible({ timeout: 60000 })
    // Quirky leaves time between two looks at an attempt, so this takes about half a minute.
    await expect(region('Results')).toBeVisible({ timeout: 120000 })
    await expect(region('Short prompt')).toContainText('Too few independent issues: 1/20.')
    await expect(region('Cheaper model')).toContainText('Breaks a condition it must meet')
    await expect(region('Progress')).toContainText('Spent in folders without a result: $0.30.')
    const payback = region('What it would take to earn back')
    await expect(payback).toBeVisible()
    await expect(payback).toContainText('Too few independent issues.')
    await expect(payback).not.toContainText('pays back after')
    await expect(payback).not.toContainText('Realized in delivery')
    await captureThemes('experiment-results', region('Results'), [plan.name])
    await press('Trade-offs')
    const candidates = region('Trade-offs').locator('tbody tr')
    await expect(candidates).toHaveCount(3)
    await expect(candidates.filter({ hasText: 'Cheaper model' })).toContainText('Ruled out: ')
    await expect(region('Trade-offs')).toContainText('Development cases can’t choose a candidate.')
    // Development evidence can never name a candidate, so no handoff is offered on this detail.
    await expect(frame.getByRole('button', { name: 'Hand off as deployment plan…' })).toHaveCount(0)
    // The list of all trade-offs has a region of the same name.
    const comparedHere = region('Trade-offs').filter({ hasText: 'Short prompt' })
    await captureThemes('trade-off', comparedHere, ['Trade-offs', WORK])
    await press('Short prompt')
    await expect(region('Results')).toContainText('$0.60')
    await captureThemes('trade-off-candidate', region('Results'), [
      'Trade-offs',
      WORK,
      'Short prompt'
    ])
    await press('Back to the trade-offs')
    await press('All trade-offs')
    const comparison = frame.getByRole('row').filter({ hasText: WORK })
    await expect(comparison).toContainText('0 of 2')
    await captureThemes('trade-offs', comparison, ['Trade-offs'])
    await press('Back to experiments')
    const finished = frame.getByRole('row').filter({ hasText: plan.name })
    await expect(finished).toContainText('Finished6/6')
    await captureThemes('experiments', finished, [])

    // A deployment only watches: qualified by nobody yet, so the gate says why and nothing goes live.
    const digest = (name: string) => canonicalDigest('e2e-deployment', name)
    const prior = {
      id: 'current',
      configuration: {
        definition: { id: 'current-def', revision: 1, digest: digest('current-def') },
        contextPolicy: null
      },
      parentDigest: digest('prior-parent'),
      capabilities: [] as string[]
    }
    await press('Deployments')
    await expect(frame.getByText('No deployments yet.')).toBeVisible()
    const deploymentPlan = {
      format: 'quirky.deployment-plan',
      version: 1,
      deploymentId: 'deployment-e2e',
      name: 'Shorter prompt rollout',
      author: { kind: 'agent', id: 'proposer' },
      candidate: {
        id: 'short',
        configuration: {
          definition: { id: 'short-def', revision: 1, digest: digest('short-def') },
          contextPolicy: null
        },
        parentDigest: configurationDigest(prior.configuration),
        capabilities: []
      },
      prior,
      scoring: { id: 'hidden-tests', revision: 1, digest: digest('scoring') },
      shortlistDigest: null,
      reviewer: {
        actor: { kind: 'user', id: 'trusted-local:desktop' },
        decisionId: 'review-e2e',
        decidedAt: 1,
        expiresAt: 4_102_444_800_000
      },
      budget: { currency: 'USD', costMicros: 5_000_000, activeMs: 3_600_000 },
      minimumUnits: 20,
      observationWindowMs: 86_400_000,
      liveTrialPercent: 25,
      criticalConstraints: ['clean-controls-pass']
    }
    // A plan naming somebody else as reviewer is refused: the file's actor is never trusted.
    await panel.chooseFile('New deployment plan', {
      ...deploymentPlan,
      reviewer: {
        ...deploymentPlan.reviewer,
        actor: { kind: 'user', id: 'mallory' }
      }
    })
    await expect(
      frame.getByText("Only the plan's reviewer can open this deployment.")
    ).toBeVisible()
    await panel.chooseFile('New deployment plan', deploymentPlan)
    await expect(frame.getByText('Shorter prompt rollout')).toBeVisible()
    await press('Shorter prompt rollout')
    await expect(frame.getByText('No verdict has qualified this candidate yet.')).toBeVisible()
    await expect(frame.getByText('Shadowing')).toBeVisible()
    await captureThemes(
      'deployment-gate',
      frame.getByRole('heading', { name: 'Shorter prompt rollout' }),
      ['Deployments', 'Shorter prompt rollout']
    )
  } finally {
    await panel.close()
  }
})
