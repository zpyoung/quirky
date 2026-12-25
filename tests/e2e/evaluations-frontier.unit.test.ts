// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  buildCohortFrontier,
  invalidateFrontier
} from '../../plugins/evaluations/src/search/cohort-frontier'
import {
  describeEntry,
  describeFrontier,
  summarizeFrontier
} from '../../plugins/evaluations/src/search/frontier-report'
import {
  fixtureArm,
  fixtureCases,
  freezeFixture,
  runFixture,
  scored
} from '../../plugins/evaluations/src/experiments/experiment-fixtures'
import { decideExperiment } from '../../plugins/evaluations/src/experiments/experiment-verdict'
import { frontierRulesFrom } from '../../plugins/evaluations/src/search/frontier-publishing'
import {
  frontierDigest,
  frontierEntriesFrom,
  type FrontierEntry,
  type FrontierRecord,
  type FrontierRules
} from '../../plugins/evaluations/src/search/frontier-records'
import {
  A,
  B,
  BASELINE,
  baseline,
  C,
  D,
  entry,
  rules,
  specExample
} from '../../plugins/evaluations/src/search/frontier-scenario.fixture'
import { comparePanels } from '../../plugins/evaluations/src/reviews/panel-comparison'
import { decisionReasons } from '../../plugins/evaluations/src/ui/decision-reasons.js'
import { frontierPanel } from '../../plugins/evaluations/src/ui/frontier-panel.js'
import { panelSection } from '../../plugins/evaluations/src/ui/reviewer-results-view.js'
import { runValues } from '../../plugins/evaluations/src/ui/run-values.js'
import runTexts from '../../plugins/evaluations/src/ui/translations.json'
import frontierTexts from '../../plugins/evaluations/src/ui/translations-frontier.json'
import outcomeTexts from '../../plugins/evaluations/src/ui/translations-outcomes.json'
import reasonTexts from '../../plugins/evaluations/src/ui/translations-reasons.json'
import verificationTexts from '../../plugins/evaluations/src/ui/translations-verification.json'

const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input)
}))

const NAMES = new Map([
  [A, 'Careful'],
  [B, 'Balanced'],
  [C, 'Fast'],
  [D, 'Early try'],
  [BASELINE, 'In use']
])
const nameOf = (digest: string) => NAMES.get(digest) ?? digest
const key = { projectKey: 'folder:/work/project', kind: 'frontier', stateId: 'frontier_1' }

const texts = new Map<string, string>(
  [runTexts, outcomeTexts, verificationTexts, reasonTexts, frontierTexts].flatMap(({ en }) =>
    Object.entries(en)
  )
)
const has = (name: string) => texts.has(name)
const t = (name: string, values: Record<string, unknown> = {}) =>
  (texts.get(name) ?? name).replaceAll(/\{(\w+)\}/g, (_match, field: string) =>
    String(values[field])
  )

let said: string
let decided: Record<string, unknown>[]
let left: string[]
let state: { projectKey: string; section: string }

beforeEach(() => {
  said = ''
  decided = []
  left = []
  state = { projectKey: key.projectKey, section: 'experiments' }
})
afterEach(() => {
  document.body.innerHTML = ''
})

function build(
  entries: FrontierEntry[] = specExample,
  changes: Partial<FrontierRules> = {}
): FrontierRecord {
  const built = buildCohortFrontier({
    rules: { ...rules, ...changes },
    entries,
    baselineDigest: BASELINE,
    events: [],
    builtAt: 20
  })
  if (!built.ok) {
    throw new Error(built.reasons.map(({ code }) => code).join())
  }
  return built.frontier
}
const loaded = (record: FrontierRecord) => ({
  digest: frontierDigest(record),
  record,
  intended: null,
  isChoiceOutdated: false
})

/** The panel over what the worker's own report says about `record`. */
async function open(record: FrontierRecord, answer: () => unknown = () => ({ ok: true })) {
  host.invoke = async (command, input) => {
    if (command === 'frontiers.act') {
      decided.push(input)
      return answer()
    }
    if (input.view === 'list') {
      return { count: 1, frontiers: [summarizeFrontier(key, loaded(record), nameOf)] }
    }
    if (input.view === 'frontier') {
      return describeFrontier(key, loaded(record), nameOf, Number(input.offset))
    }
    const noRecords = { document: () => null }
    return describeEntry(noRecords, key, loaded(record), String(input.configuration), nameOf)
  }
  const panel = frontierPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state,
    say: (text: string) => {
      said = text
    },
    draw: (nodes: Node[]) => document.body.replaceChildren(...nodes),
    explain: (error: unknown) => {
      said = String(error)
    },
    back: () => left.push('experiments'),
    openExperiment: (experimentId: string) => left.push(experimentId)
  })
  await panel.show('heading')
  return panel
}

const text = () => document.body.textContent ?? ''
async function click(name: string, within = '') {
  const target = await vi.waitFor(() => {
    const found = [...document.querySelectorAll('button')].find(
      (button) =>
        button.textContent === name && (button.closest('tr')?.textContent ?? '').includes(within)
    )
    if (!found) {
      throw new Error(`No ${name} button in: ${text()}`)
    }
    return found
  })
  target.click()
}
const openOnly = async () => {
  await click('concurrency · Risk: High')
  await vi.waitFor(() => expect(text()).toContain('Conditions'))
}
/** What the table says about one candidate, by the name of the column. */
function cells(name: string) {
  const headings = [...document.querySelectorAll('th')].map(({ textContent }) => textContent ?? '')
  const row = [...document.querySelectorAll('tbody tr')].find((candidate) =>
    candidate.textContent?.startsWith(name)
  )
  return Object.fromEntries(
    [...(row?.children ?? [])].map((cell, index) => [headings[index], cell.textContent ?? ''])
  )
}

it('shows three trade-offs without a winner, and what beats the other candidates', async () => {
  await open(build())
  expect(cells('concurrency')['Best trade-offs']).toBe('3 of 4')
  await openOnly()
  expect(text()).toContain('No single winner: these candidates are each better at something.')
  for (const name of ['Careful', 'Balanced', 'Fast']) {
    expect(cells(name).Result).toContain('Best trade-off')
  }
  expect(cells('Early try').Result).toContain('Beaten by Balanced (recall, cost, time)')
  expect(cells('In use').Candidate).toContain('Current setup')
  expect(cells('Balanced')).toMatchObject({
    recall: '95%',
    cost: '$1.20',
    time: '5m 0s',
    'Human effort': 'Unknown',
    'Independent issues': '40'
  })
  expect(cells('Early try').Result).not.toContain('Choose as the candidate')
  expect(text()).toContain('you can’t change it until new results arrive')

  await click('Choose as the candidate', 'Balanced')
  await vi.waitFor(() => expect(said).toBe('Done.'))
  expect(decided).toMatchObject([
    { action: 'name-candidate', frontierId: 'frontier_1', choice: B, digest: expect.any(String) }
  ])
})

it('never lets an unknown cost beat anything, and shows no number for it', async () => {
  const record = build([entry(A, [0.99, null, 1]), entry(B, [0.95, 1.2, 5]), baseline])
  await open(record)
  await openOnly()
  expect(cells('Careful').cost).toBe('Unknown')
  expect(cells('Balanced').Result).not.toContain('Beaten by')
  expect(cells('Careful').Result).not.toContain('Choose as the candidate')
})

it('names the quality floor and every other reason why a candidate is out', async () => {
  const metrics = rules.metrics.map((metric) =>
    metric.id === 'recall' ? { ...metric, limit: 0.9 } : metric
  )
  const entries = [
    ...specExample.filter(({ result }) => result.configurationDigest !== D),
    entry(D, [0.99, 0.1, 1], {}, { samples: 4 })
  ]
  await open(build(entries, { metrics }))
  await openOnly()
  expect(cells('Fast').Result).toContain('Below your quality floor (recall at least 90%)')
  expect(cells('Early try').Result).toContain('Not enough evidence')
  expect(text()).toContain('Quality floors and limits' + 'recall at least 90%')
})

it('keeps the complete result of the current setup when a later experiment broke off early', async () => {
  const minimumEvidence = { units: 20, unitsByKind: {}, maximumOmittedShare: 0.1 }
  const settle = (experimentId: string, armId: string, measured: number, decidedAt: number) => {
    const cases = fixtureCases(20)
    const candidates = [fixtureArm(armId)]
    const frozen = freezeFixture({ experimentId, cases, candidates, minimumEvidence })
    const reached = new Set(cases.slice(0, measured).map(({ caseId }) => caseId))
    const ledger = runFixture(frozen, (trial) => {
      if (!reached.has(trial.caseId)) {
        return {
          status: 'infrastructure-failed',
          failureReason: 'dependency_down',
          measurements: {}
        }
      }
      return trial.armId === 'leaky'
        ? {
            ...scored(1),
            constraints: [{ id: 'permissions', status: 'failed', reason: null }]
          }
        : scored(trial.armId === 'baseline' ? 0 : 1)
    })
    const evaluator = { kind: 'plugin' as const, id: 'evaluator' }
    const [verdict] = decideExperiment({ frozen, ledger, evaluator, decidedAt })
    return { verdict, plan: frozen.plan }
  }
  const complete = settle('experiment-1', 'better', 20, 10)
  const brokenOff = settle('experiment-2', 'leaky', 3, 20)
  expect([complete, brokenOff].map(({ verdict }) => verdict.outcome)).toEqual([
    'eligible',
    'rejected'
  ])

  const current = complete.verdict.baseline.configurationDigest
  const built = buildCohortFrontier({
    rules: frontierRulesFrom(complete.plan, 1),
    entries: [complete, brokenOff].flatMap(({ verdict }) => frontierEntriesFrom(verdict, null)),
    baselineDigest: current,
    events: [],
    builtAt: 30
  })
  if (!built.ok) {
    throw new Error('Expected a comparison')
  }
  await open(built.frontier)
  await click('Bug fix · Risk: High')
  await vi.waitFor(() => expect(text()).toContain('Conditions'))
  expect(cells(current).Result).toContain('Beaten by')
  expect(cells(complete.verdict.candidate.configurationDigest)).toMatchObject({
    Result: expect.stringContaining('Best trade-off'),
    'Independent issues': '20'
  })
  expect(cells(brokenOff.verdict.candidate.configurationDigest)['Independent issues']).toBe('3')
})

it('keeps a withdrawn candidate in its place, struck through with the reason', async () => {
  const record = build()
  const withdrawn = invalidateFrontier(record, {
    kind: 'candidate-withdrawn',
    subject: B,
    at: 25,
    by: { kind: 'user', id: 'owner' },
    note: 'It leaks tokens.'
  })
  await open(withdrawn)
  await openOnly()
  expect(cells('Balanced').Result).toContain('Withdrawn: Someone withdrew this candidate.')
  expect(cells('Balanced').Result).toContain('It leaks tokens.')
  expect(cells('Balanced').cost).toBe('$1.20')
  const struck = [...document.querySelectorAll('s')].map(({ textContent }) => textContent)
  expect(struck).toEqual(expect.arrayContaining(['Balanced', '$1.20']))
  expect(struck).not.toContain('Careful')
})

it('explains a choice that was refused because the results changed', async () => {
  await open(build(), () => ({ reasons: [{ code: 'frontier_replaced', subject: null }] }))
  await openOnly()
  await click('Choose as the candidate', 'Fast')
  await vi.waitFor(() => expect(said).toBe(reasonTexts.en['reason.frontier_replaced']))
})

it('offers no choice on development cases, and marks recorded results', async () => {
  const basis = { ...rules.basis, partition: 'development' as const }
  const origin = 'recorded' as const
  const entries = specExample.map((item) => ({ ...item, basis, origin }))
  await open(build(entries, { basis, origin }))
  expect(cells('concurrency').Evidence).toBe('Recorded')
  await openOnly()
  expect(text()).toContain('Development cases can’t choose a candidate.')
  expect(text()).toContain('A candidate chosen from them can’t go into live use.')
  expect(text()).not.toContain('Choose as the candidate')
})

it('withdraws only after a reason and a second look', async () => {
  await open(build())
  await openOnly()
  await click('Withdraw…', 'Fast')
  await vi.waitFor(() => expect(text()).toContain('Withdraw every result of Fast?'))
  await click('Withdraw results')
  expect(said).toBe('Write a short reason first.')
  expect(decided).toEqual([])
  const note = document.querySelector('textarea')
  if (!note) {
    throw new Error('Missing field')
  }
  note.value = 'It leaks tokens.'
  await click('Withdraw results')
  await vi.waitFor(() => expect(said).toBe('Done.'))
  expect(decided).toMatchObject([
    { action: 'withdraw', kind: 'candidate-withdrawn', subject: C, note: 'It leaks tokens.' }
  ])
})

it('draws nothing over another section or view when a late answer arrives', async () => {
  const panel = await open(build())
  const answered = host.invoke
  const waiting: (() => void)[] = []
  host.invoke = async (command, input) => {
    await new Promise<void>((resolve) => waiting.push(resolve))
    return answered(command, input)
  }
  document.body.textContent = 'Another section'
  for (const leave of [() => panel.reset(), () => (state.section = 'datasets')]) {
    const late = panel.show()
    leave()
    waiting.splice(0).forEach((resolve) => resolve())
    await late
    expect(text()).toBe('Another section')
  }
})

it('compares reviewers for each kind of work, and calls a group of four cases inconclusive', () => {
  const classes = ['bug-fix', 'feature', 'refactor'] as const
  const cases = classes.flatMap((taskClass) =>
    Array.from({ length: 4 }, (_, index) => ({
      taskId: `${taskClass}-${index}`,
      family: `${taskClass}-${index}`,
      label: index % 2 === 0 ? ('defect' as const) : ('clean-control' as const),
      taskClass,
      risk: 'high' as const,
      defects: index % 2 === 0 ? [{ id: 'd', severity: 'high' as const, known: true }] : []
    }))
  )
  const reviews = ['a', 'b', 'c'].flatMap((armId) =>
    cases.map(({ taskId, taskClass, label }) => ({
      armId,
      taskId,
      repeat: 1,
      outcome: 'completed' as const,
      reason: null,
      ran: true,
      durationMs: 60_000,
      spend:
        taskClass === 'refactor' || taskId === 'bug-fix-0'
          ? null
          : { currency: 'USD', micros: '250000' },
      tokens: null,
      findings:
        armId === 'c' && taskClass === 'feature' && label === 'defect'
          ? [{ verdict: 'defect' as const, target: 'd', severity: 'high' as const }]
          : []
    }))
  )
  const compared = comparePanels(cases, ['a', 'b'], 'c', reviews, { ended: true, undecided: 0 })
  const values = runValues({ t, language: 'en' })
  document.body.replaceChildren(
    panelSection(
      compared,
      { name: 'Third', timed: { measured: 12, missing: 0 } },
      { t, has, values, language: 'en' }
    )
  )
  const rows = [...document.querySelectorAll('table:has(caption) tbody tr')].map(
    ({ textContent }) => textContent ?? ''
  )
  const groups = rows.filter((row) => row.includes('High'))
  expect(groups).toHaveLength(3)
  for (const row of groups) {
    expect(row).toContain('Inconclusive.')
    expect(row).toContain('Too few cases that everyone completed: families 4')
  }
  const [fixes, features, refactors] = groups
  expect(fixes).toContain('Bug fixHigh0/2 (0%) → 0/2 (0%)')
  expect(fixes).toContain('$0.25 Known for 3 of 4 issue families.')
  expect(features).toContain('FeatureHigh0/2 (0%) → 2/2 (100%)')
  expect(features).toContain('$0.25 (too few cases for a range)')
  // Without a charge nobody knows the cost. It isn't free.
  expect(refactors).toContain('Unknown1m 0s')
  expect(refactors).not.toContain('$')
})

it('has every text in the same six languages', () => {
  const [english, ...others] = Object.values(frontierTexts)
  expect(others).toHaveLength(5)
  const fields = (value: string) => [...(value.match(/\{\w+\}/g) ?? [])].sort()
  for (const texts of others) {
    expect(Object.keys(texts)).toEqual(Object.keys(english))
    expect(Object.values(texts).map(fields)).toEqual(Object.values(english).map(fields))
  }
})
