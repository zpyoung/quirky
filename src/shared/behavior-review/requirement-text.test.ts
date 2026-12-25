import { expect, it } from 'vitest'
import { BehaviorReviewStateSchema, type BehaviorReviewState } from './behavior-review'
import { withoutRequirements, withRequirementText } from './requirement-text'

const version = { generation: 'g', complete: true, capturedAt: 0 }
const findings = {
  checkedAtMs: 1,
  verification: 'read',
  complete: true,
  comparedComplete: true,
  changed: [],
  changedOmitted: 0,
  others: { contradicted: 0, unverified: 2 },
  unlinkedChanges: 0
}

/** What a client makes of the reply of a host. */
function ready(requirements?: unknown): BehaviorReviewState {
  return BehaviorReviewStateSchema.parse({
    state: 'ready',
    summary: '1 behavioral change.\nTwo versions.',
    review: {
      basis: 'pinned-trees',
      before: version,
      after: version,
      partial: false,
      changes: [],
      omitted: 1,
      notCompared: 0
    },
    ...(requirements === undefined ? {} : { requirements })
  })
}

it('adds the results as the last lines and takes exactly those off again', () => {
  const state = ready({ state: 'ready', text: 'Checked.\nTwo versions.', findings })
  const told = withRequirementText(state)
  expect(told).toMatchObject({
    summary: '1 behavioral change.\nTwo versions.\nChecked.\nTwo versions.'
  })
  expect(JSON.stringify(withoutRequirements(told))).toBe(JSON.stringify(ready()))
  // Nothing was added here, so nothing of the comparison may go.
  expect(withoutRequirements(state)).toMatchObject({
    summary: '1 behavioral change.\nTwo versions.'
  })
  const other = ready()
  expect(withRequirementText(other)).toBe(other)
  expect(withoutRequirements(other)).toBe(other)
})

const observed = {
  text: 'Recorded run ci-1.',
  findings: [
    {
      scenarioId: 'SC-1',
      title: 'Once',
      symbol: 'send',
      run: 'ci-1',
      environment: 'ci',
      side: 'after',
      completions: 2
    }
  ],
  omitted: 0,
  notCompared: 0
}

it('puts what runs show after the results, and takes both off again', () => {
  const state = ready({ state: 'ready', text: 'Checked.', findings, observed })
  const told = withRequirementText(state)
  expect(told).toMatchObject({
    summary: '1 behavioral change.\nTwo versions.\nChecked.\nRecorded run ci-1.'
  })
  expect(JSON.stringify(withoutRequirements(told))).toBe(JSON.stringify(ready()))
  // A version that this client can't name is no reason to lose the verdicts.
  const [one] = observed.findings
  const newer = { ...observed, findings: [{ ...one, side: 'merged' }] }
  expect(ready({ state: 'ready', text: 'Checked.', findings, observed: newer })).toEqual(
    ready({ state: 'ready', text: 'Checked.', findings })
  )
})

it('keeps the review of a newer host whose results it can’t read', () => {
  expect(
    ready({ state: 'ready', text: 'Checked.', findings: { ...findings, changed: 'many' } })
  ).toEqual(ready())
  expect(ready({ state: 'paused', text: 'Paused.' })).toMatchObject({
    requirements: { state: 'failed' }
  })
})

it('never reads a verdict or a reason it doesn’t know as a pass', () => {
  const changed = {
    requirementId: 'R1',
    scenarios: [],
    hasMoreScenarios: false,
    verdict: 'probably_met',
    recorded: null,
    why: ['solar_flare'],
    changes: [{ kind: 'cache_changed', symbol: null }],
    hasMoreChanges: false,
    hasUnclearChange: false
  }
  expect(
    ready({
      state: 'ready',
      text: '',
      findings: { ...findings, verification: 'guessed', changed: [changed] }
    })
  ).toMatchObject({
    requirements: {
      findings: {
        verification: 'unavailable',
        changed: [{ verdict: 'unverified', why: ['unknown'], changes: [{ kind: 'code_changed' }] }]
      }
    }
  })
})
