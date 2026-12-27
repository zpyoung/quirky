// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decisionReasons } from './decision-reasons.js'
import { experimentsPanel } from './experiments-panel.js'
import { runValues } from './run-values.js'
import runTexts from './translations.json'
import experimentTexts from './translations-experiments.json'
import frontierTexts from './translations-frontier.json'
import outcomeTexts from './translations-outcomes.json'
import reasonTexts from './translations-reasons.json'

const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input)
}))

const messages = new Map(
  Object.entries({
    ...runTexts.en,
    ...outcomeTexts.en,
    ...reasonTexts.en,
    ...frontierTexts.en,
    ...experimentTexts.en
  })
)
const t = (key: string, values: Record<string, unknown> = {}) =>
  (messages.get(key) ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
const has = (key: string) => messages.has(key)

const arm = (id: string) => ({ id, name: `Setup ${id}`, setup: `Use ${id}.` })
const experiment = {
  experimentId: 'one',
  name: 'Shorter prompt',
  purpose: 'search',
  isSample: false,
  createdAt: 1,
  attempts: 4,
  done: 0,
  tested: 0,
  folders: 2,
  isUnreplayable: false,
  state: 'attempts'
}
const folder = (number: number) => {
  const workspaceId = `w${number}`
  const path = `/profile/attempts/${workspaceId}/repository`
  const task = `Fix number ${number}.`
  return { workspaceId, path, phase: 'open', arm: 'a', number, task, isWholeTask: true }
}
let folders: (Omit<ReturnType<typeof folder>, 'path'> & { path: string | null })[]
let acts: Record<string, unknown>[]
let answers: Record<string, unknown>
let status: string
let asksForRepairs: boolean

beforeEach(() => {
  document.body.innerHTML = '<div id="results"></div>'
  folders = [folder(1), folder(2)]
  acts = []
  answers = {}
  status = ''
  asksForRepairs = false
  host.invoke = async (command, input) => {
    if (command === 'experiments.act') {
      acts.push(input)
      return answers[String(input.action)] ?? { experimentId: 'one' }
    }
    if (input.view === 'list') {
      return { counts: { open: 1, ended: 0 }, folders: 2, experiments: [experiment] }
    }
    return input.view === 'folders'
      ? {
          experiment,
          arms: [arm('a'), arm('b')],
          asksForRepairs,
          environment: 'macOS 26',
          providers: 'Model 5',
          folders
        }
      : {
          experiment,
          plan: {
            name: 'Shorter prompt',
            purpose: 'search',
            intendedChange: 'Shorter?',
            author: { kind: 'user', id: 'owner' },
            taskClass: 'review',
            risk: 'low',
            baseline: arm('a'),
            candidates: [arm('b')],
            sharedSettings: 'Same',
            metrics: [{ id: 'cost', role: 'primary' }],
            constraints: ['clean-controls-pass'],
            repetitions: 1,
            confidence: 0.95,
            minimumEvidence: { units: 2, maximumOmittedShare: 0 },
            limits: { costMicros: 5_000_000 },
            trialTimeoutMs: 60_000,
            environment: 'macOS 26',
            providers: 'Model 5'
          },
          approval: { by: 'owner', at: 1 },
          preview: null,
          results: null,
          scoresWhatIsThere: false,
          foldersElsewhere: 3,
          spentWithoutResult: 0
        }
  }
})
afterEach(() => vi.restoreAllMocks())

const text = () => document.body.textContent ?? ''
const buttons = (name: string) =>
  [...document.querySelectorAll('button')].filter(({ textContent }) => textContent === name)
const press = (name: string, index = 0) => {
  const found = buttons(name).at(index)
  if (!found) {
    throw new Error(`No ${name} in: ${text()}`)
  }
  found.click()
}
function type(id: string, value: string | boolean) {
  const control = document.getElementById(id)
  if (control instanceof HTMLInputElement && typeof value === 'boolean') {
    control.checked = value
  } else if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) {
    control.value = String(value)
  } else {
    throw new TypeError(`No field ${id}`)
  }
  control.dispatchEvent(new Event('change'))
}
const valueOf = (id: string) => {
  const control = document.getElementById(id)
  return control instanceof HTMLInputElement ? control.value : null
}

async function openPanel() {
  const panel = experimentsPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state: { section: 'experiments', projectKey: 'project:shop' },
    say: (message: string) => (status = message),
    draw: (nodes: Node[]) => document.getElementById('results')?.replaceChildren(...nodes),
    explain: (error: unknown) => {
      throw error
    },
    openRun: () => {},
    openCase: () => {}
  })
  await panel.show()
  return panel
}

async function openFolderPage() {
  await openPanel()
  press('Shorter prompt')
  await vi.waitFor(() => expect(text()).toContain('Open folders of other experiments: 3.'))
  press('Show folders')
  await vi.waitFor(() => expect(text()).toContain('Attempt 1: Setup a'))
}

it('sends an amount that nobody entered as unknown, and never a wrong one', async () => {
  await openFolderPage()
  press('Take results')
  expect(status).toBe('Mark at least one folder as done.')
  type('isDone-w1', true)
  type('cost-w1', 'free')
  press('Take results')
  expect(status).toContain('say whether it had a new session')
  type('isNewSession-w1', 'yes')
  press('Take results')
  expect(status).toContain('enter plain numbers')
  expect(acts).toEqual([])

  type('cost-w1', '0,25')
  type('hasProviders-w1', true)
  answers['take-results'] = { experimentId: 'one', taken: 1, refused: [] }
  press('Take results')
  await vi.waitFor(() => expect(status).toBe('Results taken: 1.'))
  expect(acts).toEqual([
    {
      projectKey: 'project:shop',
      action: 'take-results',
      experimentId: 'one',
      results: [
        {
          workspaceId: 'w1',
          ended: 'answered',
          durationMs: null,
          spend: { currency: 'USD', micros: 250_000 },
          isNewSession: true,
          environment: null,
          providers: 'Model 5',
          repair: null
        }
      ]
    }
  ])
})

it.each([
  ['cost', '1,250', 'enter plain numbers'],
  ['failedChecks', '101', 'enter plain numbers'],
  ['resetSteps', '0', 'a reset can only follow one of its failed checks'],
  ['resetSteps', '3', 'a reset can only follow one of its failed checks']
])('sends no %s of %s, and says why', async (field, typed, reason) => {
  asksForRepairs = true
  await openFolderPage()
  type('isDone-w1', true)
  type('isNewSession-w1', 'yes')
  type('failedChecks-w1', '2')
  type(`${field}-w1`, typed)
  press('Take results')
  expect(status).toContain(`Attempt 1: ${reason}`)
  expect(acts).toEqual([])
})

it('keeps what is typed for the other folders, and says why a result was refused', async () => {
  await openFolderPage()
  type('isDone-w1', true)
  type('isNewSession-w1', 'yes')
  type('minutes-w2', '12')
  answers['take-results'] = {
    experimentId: 'one',
    taken: 0,
    refused: [{ workspaceId: 'w1', problem: 'submission_too_large', detail: null }]
  }
  press('Take results')
  await vi.waitFor(() => expect(status).toContain('too large to save. The folder is still there'))
  expect(valueOf('minutes-w2')).toBe('12')
})

it('closes a folder only after asking what it cost, and takes no answer for unknown', async () => {
  await openFolderPage()
  press('Close folder')
  expect(text()).toContain('Work that you haven’t taken will be deleted.')
  press('Go back')
  expect(text()).not.toContain('will be deleted.')
  expect(acts).toEqual([])
  press('Close folder')
  expect(text()).toContain('What did it cost so far')
  press('Close folder')
  await vi.waitFor(() =>
    expect(acts).toMatchObject([{ action: 'close-folder', workspaceId: 'w1', spentMicros: null }])
  )
})

it.each([
  ['0', 0],
  ['1.25', 1_250_000]
])('saves the %s dollars that a folder without a result cost', async (typed, spentMicros) => {
  await openFolderPage()
  type('cost-w1', '3')
  press('Close folder')
  expect(valueOf('closing-cost-w1')).toBe('3')
  type('closing-cost-w1', 'a lot')
  press('Close folder')
  expect(status).toContain('Attempt 1: enter plain numbers')
  expect(acts).toEqual([])
  type('closing-cost-w1', typed)
  press('Close folder')
  await vi.waitFor(() => expect(acts).toMatchObject([{ action: 'close-folder', spentMicros }]))
})

it.each([
  [null, 'nobody said what all of them cost'],
  [1_250_000, 'Spent in folders without a result: $1.25']
])('shows on the page of the experiment what was lost: %s', async (spentWithoutResult, said) => {
  withExperiment({ folders: 0 }, { spentWithoutResult })
  await openPanel()
  press('Shorter prompt')
  await vi.waitFor(() => expect(text()).toContain(said))
})

/** Changes what the worker says about the only experiment. */
function withExperiment(change: object, page: object = {}) {
  const { invoke } = host
  host.invoke = async (command, input) => {
    const answer = await invoke(command, input)
    return input.view === 'experiment' && answer !== null && typeof answer === 'object'
      ? { ...answer, ...page, experiment: { ...experiment, ...change } }
      : answer
  }
}

it('shows in the list which experiment has open folders', async () => {
  await openPanel()
  expect(document.querySelector('tbody')?.textContent).toContain(
    'Waiting for 4 attempts · Open folders: 2'
  )
})

it('says what an approval of a search uses up, and asks only to remove a plan nobody approved', async () => {
  const preview = {
    digest: 'd1',
    cases: 2,
    families: 1,
    attempts: 4,
    reasons: [],
    advisories: []
  }
  withExperiment({ state: 'planned', attempts: null, folders: 0 }, { approval: null, preview })
  await openPanel()
  press('Shorter prompt')
  await vi.waitFor(() =>
    expect(text()).toContain('validation and holdout cases that already have results')
  )
  expect(text()).toContain('Kind of taskReviewRiskLow')
  press('Remove plan')
  await vi.waitFor(() => expect(acts).toMatchObject([{ action: 'remove', experimentId: 'one' }]))
})

it('offers no more folders after a case was erased, and still a way to end the experiment', async () => {
  withExperiment({ isUnreplayable: true, done: 1, folders: 0 })
  await openPanel()
  press('Shorter prompt')
  await vi.waitFor(() =>
    expect(text()).toContain('A case of this experiment was erased, so it can’t go on.')
  )
  expect(buttons('Open folders')).toEqual([])
  expect(buttons('Score what is there')).toHaveLength(1)
  expect(buttons('Cancel experiment')).toHaveLength(1)
})

it('calls an attempt that cost too much over the limit, not out of time', async () => {
  const arms = [{ armId: 'a', planned: 2, scored: 1, overLimit: 1, unscored: 0, missing: 0 }]
  withExperiment(
    { state: 'finished', folders: 0 },
    { results: { unscored: 0, candidates: [], arms, repairs: [], frontierId: null } }
  )
  await openPanel()
  press('Shorter prompt')
  await vi.waitFor(() => expect(text()).toContain('Over the limit'))
  expect(text()).toContain('Setup a21100')
  expect(text()).not.toContain('Ran out of time')
})

it.each([
  ['Worse than the current setup', ['metric_worse', 'no_improvement']],
  ['Breaks a condition it must meet', ['limit_failed', 'metric_worse', 'primary_better']],
  ['No better than the current setup', ['no_improvement', 'cost_unknown']]
])('says “%s” for the reason that decided, not for one after it', async (verdict, codes) => {
  const candidate = {
    armId: 'b',
    outcome: 'rejected',
    reasons: codes.map((code) => ({ code, subject: 'cost' })),
    coverage: { units: 2, plannedPairs: 2, completePairs: 2, omittedPairs: 0 },
    unmet: [],
    metrics: [],
    leftOut: []
  }
  withExperiment(
    { state: 'finished', folders: 0 },
    { results: { unscored: 0, candidates: [candidate], arms: [], repairs: [], frontierId: null } }
  )
  await openPanel()
  press('Shorter prompt')
  await vi.waitFor(() =>
    expect(document.querySelector('[aria-label="Setup b"] strong')?.textContent).toBe(verdict)
  )
})

it('says that a folder is gone, and asks for nothing about it', async () => {
  folders = [{ ...folder(1), path: null }]
  await openFolderPage()
  expect(text()).toContain('The folder is gone. This attempt has no result.')
  expect(document.getElementById('isDone-w1')).toBeNull()
  expect(buttons('Take results')).toEqual([])
})

it('copies the whole task, the folder and the setup of each attempt', async () => {
  folders = [{ ...folder(1), task: 'Fix', isWholeTask: false }]
  const { invoke } = host
  host.invoke = async (command, input) =>
    input.view === 'task'
      ? input.offset === 0
        ? { text: 'Fix every', nextOffset: 9 }
        : { text: ' caller.', nextOffset: null }
      : invoke(command, input)
  folders.push(folder(2))
  await openFolderPage()
  let copied = ''
  Object.assign(document, {
    execCommand: () => {
      copied = document.querySelector('textarea')?.value ?? ''
      return true
    }
  })
  press('Copy list')
  await vi.waitFor(() => expect(status).toBe('List copied.'))
  expect(copied).toContain('Folder: /profile/attempts/w1/repository')
  expect(copied).toContain('How to work: Use a.')
  expect(copied).toContain('Task: Fix every caller.')
  expect(document.querySelector('textarea')).toBeNull()
})

const conditions = {
  taskClass: 'bug-fix',
  risk: 'low',
  partition: 'validation',
  dataset: { id: 'freeze', revision: 2 },
  nature: 'measured',
  origin: 'recorded'
}
const passed = {
  id: 'hidden-tests-passed',
  unit: 'share',
  direction: 'maximize',
  category: 'quality',
  tolerance: 0,
  limit: 0.9,
  range: { min: 0, max: 1 }
}
const candidateRow = {
  configuration: 'c1',
  name: 'Setup b',
  isBaseline: false,
  standing: 'infeasible',
  canChoose: false,
  reasons: [{ code: 'constraint_failed', subject: 'check:builds' }],
  beatenBy: [],
  tiedWith: [],
  unclearAgainst: [],
  withdrawal: null,
  measurements: { 'hidden-tests-passed': { value: 1, low: 1, high: 1, samples: 8 } },
  decidedAt: 1
}
const measures = { metrics: [passed], constraints: ['check:builds'] }
const tradeoffAnswers: Record<string, Record<string, unknown>> = {
  list: {
    count: 1,
    frontiers: [
      {
        frontierId: 'f1',
        ...conditions,
        limited: [passed],
        builtAt: 1,
        candidates: 1,
        best: 0,
        candidate: null,
        isChoiceOutdated: false
      }
    ]
  },
  frontier: {
    frontierId: 'f1',
    digest: 'd1',
    ...conditions,
    ...measures,
    minimumUnits: 2,
    providers: 'p',
    fixedAt: 1,
    builtAt: 1,
    problems: [],
    advisories: [],
    candidate: null,
    isChoiceOutdated: false,
    offset: 0,
    pageSize: 10,
    rowCount: 1,
    best: 0,
    rows: [candidateRow]
  },
  entry: {
    frontierId: 'f1',
    ...conditions,
    ...measures,
    row: candidateRow,
    parent: null,
    resultCount: 1,
    results: [
      {
        evidenceId: 'e1',
        experimentId: 'one',
        intendedChange: 'Shorter?',
        decidedAt: 1,
        outcome: 'rejected',
        measurements: candidateRow.measurements,
        constraints: [{ id: 'check:builds', status: 'failed' }],
        coverage: null,
        reasons: []
      }
    ]
  }
}
/** Answers the trade-offs as the worker does, and the rest as before. */
function withTradeoffs(asked: Record<string, unknown>[] = []) {
  const { invoke } = host
  host.invoke = async (command, input) => {
    if (command !== 'frontiers.read') {
      return invoke(command, input)
    }
    asked.push(input)
    return tradeoffAnswers[String(input.view)]
  }
  return asked
}

it('leads from the experiments to the trade-offs, to a result and to the experiment behind it', async () => {
  withTradeoffs()
  await openPanel()
  press('Trade-offs')
  await vi.waitFor(() => expect(text()).toContain('Hidden tests passed at least 90%'))
  press('Back to experiments')
  await vi.waitFor(() => expect(buttons('Try the sample')).toHaveLength(1))

  press('Trade-offs')
  await vi.waitFor(() => expect(buttons('Bug fix · Risk: Low')).toHaveLength(1))
  press('Bug fix · Risk: Low')
  await vi.waitFor(() => expect(text()).toContain('Setup b'))
  expect(text()).toContain('Check “builds” passes')
  expect(text()).not.toMatch(/hidden-tests-passed|check:/)
  press('Setup b')
  await vi.waitFor(() => expect(buttons('Open the experiment')).toHaveLength(1))
  press('Open the experiment')
  await vi.waitFor(() => expect(text()).toContain('Open folders of other experiments: 3.'))
  press('Back to Experiments')
  await vi.waitFor(() => expect(buttons('Shorter prompt')).toHaveLength(1))
})

it('opens the comparison that a verdict went into, and starts from the list the next time', async () => {
  const asked = withTradeoffs()
  const { invoke } = host
  host.invoke = async (command, input) => {
    const answer = await invoke(command, input)
    return input.view === 'experiment' && typeof answer === 'object'
      ? {
          ...answer,
          results: { unscored: 0, candidates: [], arms: [], repairs: [], frontierId: 'f1' }
        }
      : answer
  }
  const panel = await openPanel()
  press('Shorter prompt')
  await vi.waitFor(() => expect(text()).toContain('Open folders of other experiments: 3.'))
  press('Trade-offs')
  await vi.waitFor(() => expect(text()).toContain('Hidden tests passed at least 90%'))
  expect(asked).toMatchObject([{ view: 'frontier', frontierId: 'f1' }])

  panel.reset()
  await panel.show()
  expect(buttons('Shorter prompt')).toHaveLength(1)
  press('Trade-offs')
  await vi.waitFor(() => expect(asked.at(-1)).toMatchObject({ view: 'list' }))
})

it('doesn’t draw the experiments over the trade-offs when their answer comes late', async () => {
  withTradeoffs()
  const { invoke } = host
  let answer = () => {}
  const panel = await openPanel()
  host.invoke = async (command, input) => {
    if (command === 'experiments.read') {
      await new Promise<void>((resolve) => (answer = resolve))
    }
    return invoke(command, input)
  }
  const late = panel.show()
  press('Trade-offs')
  await vi.waitFor(() => expect(buttons('Bug fix · Risk: Low')).toHaveLength(1))
  answer()
  await late
  expect(buttons('Bug fix · Risk: Low')).toHaveLength(1)
  expect(buttons('Shorter prompt')).toHaveLength(0)
})

it('gives a paired device a way to the number of trade-offs', async () => {
  host.invoke = async (command) =>
    command === 'frontiers.read' ? { count: 7 } : { counts: { open: 0, ended: 1, folders: 0 } }
  await openPanel()
  press('Trade-offs')
  await vi.waitFor(() => expect(text()).toContain('Trade-offs7'))
})

it('shows the conservative net it ranks by, with realized delivery savings apart', async () => {
  const entry = {
    experimentId: 'one',
    verdictId: 'v1',
    candidateDigest: 'c'.repeat(64),
    armId: 'b',
    oneTimeMicros: 40_000_000,
    baseline: { perSuccessMicros: 3_200_000, successes: 3, trials: 3 },
    candidate: { perSuccessMicros: 2_400_000, successes: 3, trials: 3 },
    blockers: [],
    currency: 'USD',
    volume: 1_000,
    horizonMonths: 12,
    unitSavingsMicros: 800_000,
    unitSavingsLowMicros: 800_000,
    unitSavingsHighMicros: 800_000,
    paybackCompletions: 50,
    projectedNetMicros: 999_000_000,
    conservativeProjectedNetMicros: 760_000_000,
    conservativePaybackCompletions: 50,
    savingsBasis: 'offline-estimate',
    delivery: {
      baseline: { state: 'complete', successes: 3 },
      candidate: { state: 'complete', successes: 3 },
      windowDays: 7
    },
    realizedUnitSavingsMicros: 800_000,
    realizedGrossSavingsMicros: 800_000_000,
    realizedPaybackCompletions: 50,
    realizedProjectedNetMicros: 123_000_000,
    isEligible: true,
    reasons: []
  }
  const { invoke } = host
  host.invoke = async (command, input) => {
    const answer = await invoke(command, input)
    return input.view === 'list' && answer !== null && typeof answer === 'object'
      ? { ...answer, paybackRanking: [entry] }
      : answer
  }
  await openPanel()
  await vi.waitFor(() => expect(text()).toContain('pays back after 50 verified completions'))
  expect(text()).toContain('$760.00')
  expect(text()).toContain(
    'Realized in delivery: saves $0.80 per verified completion over a 7-day window, from 3 confirmed issues.'
  )
  expect(text()).not.toContain('$999.00')
  expect(text()).not.toContain('$123.00')
})

it('labels a non-USD entry in its own currency, never as dollars', async () => {
  const entry = {
    experimentId: 'one',
    armId: 'b',
    candidateDigest: 'c'.repeat(64),
    currency: 'EUR',
    volume: 1_000,
    horizonMonths: 12,
    paybackCompletions: 50,
    projectedNetMicros: 999_000_000,
    conservativeProjectedNetMicros: 760_000_000,
    conservativePaybackCompletions: 50,
    realizedUnitSavingsMicros: 800_000,
    isEligible: true,
    reasons: [],
    delivery: { candidate: { successes: 3 }, windowDays: 7 }
  }
  const { invoke } = host
  host.invoke = async (command, input) => {
    const answer = await invoke(command, input)
    return input.view === 'list' && answer !== null && typeof answer === 'object'
      ? { ...answer, paybackRanking: [entry] }
      : answer
  }
  await openPanel()
  await vi.waitFor(() => expect(text()).toContain('pays back after 50 verified completions'))
  expect(text()).toContain('€760.00')
  expect(text()).toContain('€0.80')
  expect(text()).not.toContain('$760.00')
})

it('shows only the blocking reason for an ineligible entry, with no projection', async () => {
  const entry = {
    experimentId: 'one',
    armId: 'b',
    candidateDigest: 'c'.repeat(64),
    currency: 'USD',
    volume: 1_000,
    horizonMonths: 12,
    paybackCompletions: 50,
    projectedNetMicros: 760_000_000,
    conservativeProjectedNetMicros: 760_000_000,
    conservativePaybackCompletions: 50,
    realizedUnitSavingsMicros: 800_000,
    isEligible: false,
    reasons: [{ code: 'delivery_unknown', subject: 'one', evidenceIds: [] }],
    delivery: { candidate: { successes: 0 }, windowDays: 7 }
  }
  const { invoke } = host
  host.invoke = async (command, input) => {
    const answer = await invoke(command, input)
    return input.view === 'list' && answer !== null && typeof answer === 'object'
      ? { ...answer, paybackRanking: [entry] }
      : answer
  }
  await openPanel()
  await vi.waitFor(() => expect(text()).toContain('delivered cost of this change isn’t known yet'))
  expect(text()).not.toContain('pays back after')
  expect(text()).not.toContain('Realized in delivery')
})
