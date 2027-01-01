// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JudgedLoop } from '../../plugins/evaluations/src/loops/loop-outcomes'
import {
  countLoops,
  describeLoop,
  describeLoops
} from '../../plugins/evaluations/src/loops/loop-report'
import { judgedLoop, LOOP_START } from '../../plugins/evaluations/src/loops/loop-scenario.fixture'
import {
  loopChoiceScope,
  recommendLoopPolicy,
  type LoopRecommendation
} from '../../plugins/evaluations/src/loops/loop-recommendation'
import {
  buildLoopPolicyCandidate,
  loopPolicyCandidateDigest,
  type LoopPolicyCandidate
} from '../../plugins/evaluations/src/loops/loop-policy-candidate'
import { policyOf } from '../../plugins/evaluations/src/loops/loop-cohorts'
import { loopArmPolicySchema } from '../../plugins/evaluations/src/loops/loop-paired-run'
import {
  createLoopPairedRun,
  loopPairedComparisonSchema,
  type LoopPairedComparison,
  type LoopPairedRun
} from '../../plugins/evaluations/src/loops/loop-paired-run'
import type { LoopSyncState } from '../../plugins/evaluations/src/loops/loop-store'
import { decisionReasons } from '../../plugins/evaluations/src/ui/decision-reasons.js'
import { outcomesPanel } from '../../plugins/evaluations/src/ui/outcomes-panel.js'
import {
  codesIn,
  codesWithoutText,
  sourceFiles
} from '../../plugins/evaluations/src/ui/reason-codes.fixture'
import { runValues } from '../../plugins/evaluations/src/ui/run-values.js'
import runTexts from '../../plugins/evaluations/src/ui/translations.json'
import loopTexts from '../../plugins/evaluations/src/ui/translations-loops.json'
import outcomeTexts from '../../plugins/evaluations/src/ui/translations-outcomes.json'
import reasonTexts from '../../plugins/evaluations/src/ui/translations-reasons.json'
import verificationTexts from '../../plugins/evaluations/src/ui/translations-verification.json'

const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input)
}))

const texts = new Map<string, string>(
  [runTexts, outcomeTexts, verificationTexts, loopTexts, reasonTexts].flatMap(({ en }) =>
    Object.entries(en)
  )
)
const has = (name: string) => texts.has(name)
const t = (name: string, values: Record<string, unknown> = {}) =>
  (texts.get(name) ?? name).replaceAll(/\{(\w+)\}/g, (_match, field: string) =>
    String(values[field])
  )
const text = () => document.body.textContent ?? ''

const complete: LoopSyncState = {
  checkedAt: LOOP_START,
  completeAt: LOOP_START,
  isPartial: false,
  waiting: 0,
  gaps: [],
  problem: null
}
const unlinked = (loopId: string, summary?: Parameters<typeof judgedLoop>[2]): JudgedLoop =>
  judgedLoop(
    loopId,
    {
      outcome: { state: 'unknown', from: 'loop', reason: 'issue_not_linked' },
      issueId: null,
      taskClass: null,
      risk: null
    },
    summary
  )

let loops: JudgedLoop[]
let sync: LoopSyncState | null
let storedRecommendations: readonly LoopRecommendation[]
let storedCandidates: LoopPolicyCandidate[]
let storedRuns: LoopPairedRun[]
let storedComparisons: LoopPairedComparison[]
let storedFoldersByRun: Record<
  string,
  { workspaceId: string; arm: string; caseKey: string | null; path: string | null }[]
>
let storedFamilyOf: ReadonlyMap<string, string>
let storedPolicyChoices: ReadonlyMap<string, string>
let isPaired: boolean
let hasRule: boolean
let acts: Record<string, unknown>[]
let answer: () => unknown
let said: string

beforeEach(() => {
  loops = [unlinked('a')]
  storedRecommendations = []
  storedCandidates = []
  storedRuns = []
  storedComparisons = []
  storedFoldersByRun = {}
  storedFamilyOf = new Map()
  storedPolicyChoices = new Map()
  sync = complete
  isPaired = false
  hasRule = true
  acts = []
  answer = () => ({ ok: true })
  said = ''
})
afterEach(() => {
  document.body.innerHTML = ''
})

async function click(name: string) {
  const target = await vi.waitFor(() => {
    const found = [...document.querySelectorAll('button')].find((item) => item.textContent === name)
    if (!found) {
      throw new Error(`No button ${name} in: ${text()}`)
    }
    return found
  })
  target.click()
}
const factOf = (name: string) =>
  [...document.querySelectorAll('dt')].find((term) => term.textContent === name)?.nextElementSibling
    ?.textContent
const shows = (wanted: string) => vi.waitFor(() => expect(text()).toContain(wanted))

/** The Outcomes tab without a success rule, over what the worker's own report says. */
async function open(first = 'loops.notMeasured') {
  host.invoke = async (command, input) => {
    if (command === 'loops.act') {
      acts.push(input)
      return answer()
    }
    if (command === 'loops.read') {
      if (isPaired) {
        return countLoops(loops, sync)
      }
      const wanted = loops.find(({ loopId }) => loopId === input.loopId)
      return wanted
        ? describeLoop(wanted, { hasRule })
        : describeLoops(
            loops,
            {
              sync,
              isObserving: true,
              hasRule,
              recommendations: storedRecommendations,
              candidates: storedCandidates,
              pairedRuns: storedRuns,
              comparisons: storedComparisons,
              openFoldersByRun: storedFoldersByRun,
              familyOf: storedFamilyOf,
              familyDigest: FAMILY_DIGEST,
              ruleDigest: RULE_DIGEST,
              policyChoices: storedPolicyChoices,
              now: LOOP_START + 60_000
            },
            Number(input.offset)
          )
    }
    return { rules: [], report: null, tracking: { on: false, sources: [] }, canManage: false }
  }
  const panel = outcomesPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state: { projectKey: 'folder:/work/notes', section: 'outcomes' },
    say: (words: string) => {
      said = words
    },
    draw: (nodes: Node[]) => document.body.replaceChildren(...nodes),
    explain: (error: unknown) => {
      said = String(error)
    },
    openRun: () => {}
  })
  await panel.show('heading')
  await click(t('loops.show'))
  await shows(t(first))
  return panel
}

const FAMILY_DIGEST = 'a'.repeat(64)
const RULE_DIGEST = 'b'.repeat(64)
const REC_CONDITIONS = {
  objective: 'complete',
  agent: 'claude',
  model: 'model-a',
  judge: null,
  taskClass: 'bug-fix',
  risk: 'low'
}

/** Twenty confirmed loops of one setup against twenty failed of another, each its own family. */
function qualifiedCohort(): { loops: JudgedLoop[]; recommendation: LoopRecommendation } {
  const failed = { state: 'failed' as const, from: 'issue' as const, reason: 'reverted' }
  const group = (name: string, sessionPolicy: string, outcome: JudgedLoop['outcome']) =>
    Array.from({ length: 20 }, (_, index) =>
      judgedLoop(`${name}-${index}`, { issueId: `SHOP-${name}-${index}`, outcome }, (before) => ({
        ...before,
        policy: { ...before.policy, sessionPolicy }
      }))
    )
  const cohort = [
    ...group('fresh', 'fresh', { state: 'confirmed', from: 'issue', reason: 'stayed-fixed' }),
    ...group('same', 'continue', failed)
  ]
  const familyOf = new Map(
    cohort.map((loop) => [loop.issueId ?? loop.loopId, `family-${loop.loopId}`])
  )
  storedFamilyOf = familyOf
  const result = recommendLoopPolicy({
    projectKey: 'folder:/work/notes',
    loops: cohort,
    conditions: REC_CONDITIONS,
    requestedBy: { kind: 'user', id: 'owner' },
    isHistoryComplete: true,
    familyOf,
    familyDigest: FAMILY_DIGEST,
    ruleDigest: RULE_DIGEST,
    withdrawnScopes: [],
    selectedPolicyDigest: null,
    now: LOOP_START
  })
  if (!result.ok) {
    throw new Error(`expected a qualification, got ${JSON.stringify(result.reasons)}`)
  }
  return { loops: cohort, recommendation: result.recommendation }
}

it('shows a loop’s own word and the outcome apart, so that verified never reads as a success', async () => {
  await open()
  expect(text()).toContain('Finished and checked')
  expect(text()).toContain('Outcome unknown: no linked issue')
  expect(text()).toContain('Not enough loops to compare (0 of 20)')
  expect(text()).toContain('no task type or risk recorded (1)')
  expect(text()).not.toContain('Some history is missing')
  expect(text()).toContain('Not listed: loops in a repository that belongs to several projects.')
  expect(text()).not.toContain('loops that run over SSH')
})

it('says what is missing instead of showing a partial history as whole', async () => {
  loops = [{ ...unlinked('a'), isUnreadable: true }]
  sync = { ...complete, completeAt: null, waiting: 3, problem: 'scope_denied' }
  await open()
  expect(text()).toContain(
    'Some history is missing: Evaluations may not read loops here, the list was never read to its end, can’t be read: 1, not read yet: 3'
  )
})

it('says that the list is cut short, and when nothing was read for a long time', async () => {
  const HOUR = 3_600_000
  sync = {
    ...complete,
    isPartial: true,
    gaps: [{ from: LOOP_START - 9 * HOUR, to: LOOP_START - 2 * HOUR }]
  }
  await open()
  const { time } = runValues({ t, language: 'en' })
  expect(text()).toContain('Some history is missing: the last list wasn’t read to its end')
  expect(text()).toContain(
    `Loops weren’t read during these times: ${time(LOOP_START - 9 * HOUR)} – ${time(LOOP_START - 2 * HOUR)}.`
  )
})

it('opens the linked issue only while a success rule gives it a page', async () => {
  const link = {
    issueKey: 'linear:SHOP-1',
    issueId: 'SHOP-1',
    by: 'trusted-local:desktop',
    at: LOOP_START,
    note: 'Its work.'
  }
  const pending = { state: 'pending' as const, from: 'loop' as const, reason: 'loop_open' }
  loops = [judgedLoop('a', { link, links: [link], outcome: pending })]
  hasRule = false
  const panel = await open()
  const issueButton = () => document.querySelector('[data-focus="issue"]')
  document.querySelector<HTMLButtonElement>('[data-focus="loop:a"]')?.click()
  await shows('Link an issue only if')
  expect(text()).toContain('SHOP-1')
  expect(text()).toContain('Desktop app')
  expect(text()).not.toContain('linear:SHOP-1')
  expect(issueButton()).toBeNull()
  hasRule = true
  await panel.show()
  expect(issueButton()).not.toBeNull()
})

it('shows an unknown amount as unknown, never as zero', async () => {
  loops = [
    unlinked('a', (before) => ({
      ...before,
      total: {
        cost: { micros: null, quality: 'unavailable' },
        assumedMicros: 0,
        activeMs: null,
        waitingMs: null
      },
      restores: null
    }))
  ]
  await open()
  const [row] = document.querySelectorAll('tbody tr')
  expect(row.lastElementChild?.textContent).toBe('Unavailable')
  document.querySelector<HTMLButtonElement>('[data-focus="loop:a"]')?.click()
  await shows('Working time')
  expect(
    [
      'Working time',
      'Waiting time',
      'Times it went back to an earlier result',
      'Times a limit was raised'
    ].map(factOf)
  ).toEqual(['Unknown', 'Unknown', 'Unknown', 'Unknown'])
})

it('says on the page of a loop when a problem came after its window', async () => {
  loops = [judgedLoop('a', { laterProblem: true })]
  await open()
  document.querySelector<HTMLButtonElement>('[data-focus="loop:a"]')?.click()
  await shows('Working time')
  expect(factOf('Outcome')).toMatch(/^Confirmed/)
  expect(factOf('Problems after the window')).toBe('Yes')
})

it('says which result someone chose for the loop', async () => {
  loops = [
    unlinked('a', (before) => ({
      ...before,
      interventions: { ...before.interventions, resultChosen: { checkpoint: 4 } }
    }))
  ]
  await open()
  document.querySelector<HTMLButtonElement>('[data-focus="loop:a"]')?.click()
  await shows('Chosen resultCheckpoint 4')
})

it('names a setup only when enough loops held up, and says that this proves no reason', async () => {
  const failed = { state: 'failed' as const, from: 'issue' as const, reason: 'reverted' }
  const group = (name: string, sessionPolicy: string, changes: Partial<JudgedLoop>, count = 20) =>
    Array.from({ length: count }, (_, index) => ({
      ...judgedLoop(`${name}-${index}`, {}, (before) => ({
        ...before,
        policy: { ...before.policy, sessionPolicy }
      })),
      ...changes
    }))
  loops = [...group('new', 'fresh', {}), ...group('same', 'continue', { outcome: failed }, 19)]
  const panel = await open()
  expect(text()).toContain('Not enough loops to compare (19 of 20)')
  expect(text()).not.toContain('More loops held up')

  loops.push(...group('last', 'continue', { outcome: failed }, 1))
  await panel.show()
  expect(text()).toContain('More loops held up with: Until done · As soon as the agent is idle')
  expect(text()).toContain('doesn’t prove')
})

it('links a loop to an issue with a reason, and explains a refusal without losing the text', async () => {
  await open()
  document.querySelector<HTMLButtonElement>('[data-focus="loop:a"]')?.click()
  await shows('Link an issue only if')
  const type = (id: string, value: string) => {
    const input = document.querySelector<HTMLInputElement>(`#${id}`)
    if (!input) {
      throw new Error(`No field ${id}`)
    }
    input.value = value
  }
  await click('Link to the issue')
  expect(acts).toEqual([])

  type('loop-issue', 'SHOP-1')
  type('loop-note', 'It did the work.')
  answer = () => ({ problem: 'issue_ambiguous', detail: 'linear:SHOP-1' })
  await click('Link to the issue')
  await vi.waitFor(() => expect(said).toContain('linear:SHOP-1'))
  expect(document.querySelector<HTMLInputElement>('#loop-note')?.value).toBe('It did the work.')
  expect(acts).toEqual([
    {
      projectKey: 'folder:/work/notes',
      action: 'link',
      loopId: 'a',
      issue: 'SHOP-1',
      note: 'It did the work.'
    }
  ])
})

it('shows a paired device only counts, and says when they lack something', async () => {
  isPaired = true
  loops = []
  sync = null
  const panel = await open('loops.onDesktop')
  expect(text()).toContain('Some history is missing: the list was never read to its end')
  loops = [unlinked('a'), unlinked('b')]
  sync = complete
  await panel.show()
  expect(text()).not.toContain('Some history is missing')
  expect(document.querySelectorAll('table, input')).toHaveLength(0)
  expect(document.querySelector('dl')?.textContent).toContain('Loops2')
})

it('has a text in every language for each reason about loops', () => {
  // these two only steer the reading, and nobody sees them
  const hidden = new Set(['cursor_expired', 'loop_not_found'])
  const codes = codesIn(sourceFiles('loops')).filter((code) => !hidden.has(code))
  expect(new Set(codes).size).toBeGreaterThan(12)
  expect(codesWithoutText(codes)).toEqual([])
})

it('names the cohort on a recommendation card and withdraws that card only', async () => {
  const { loops: cohort, recommendation } = qualifiedCohort()
  loops = cohort
  storedRecommendations = [recommendation]
  await open()
  await shows('Inactive. Nothing was changed or started')
  expect(text()).toContain('Bug fix')
  expect(text()).toContain('20 held up, 0 failed, 0 unknown and 0 left out, of 20 loops.')
  await click('Keep this setup')
  await vi.waitFor(() =>
    expect(acts).toContainEqual({
      projectKey: 'folder:/work/notes',
      action: 'set-policy-choice',
      policyDigest: recommendation.policyDigest,
      conditions: REC_CONDITIONS
    })
  )
  await click('Withdraw this setup')
  await vi.waitFor(() =>
    expect(acts).toContainEqual({
      projectKey: 'folder:/work/notes',
      action: 'withdraw-policy',
      policyDigest: recommendation.policyDigest,
      conditions: REC_CONDITIONS
    })
  )
})

it('shows no controls on a recommendation that a later regression ended', async () => {
  const { loops: cohort, recommendation } = qualifiedCohort()
  loops = cohort.map((loop, index) => (index === 0 ? { ...loop, laterProblem: true } : loop))
  storedRecommendations = [recommendation]
  await open()
  await shows('No longer applies:')
  expect(text()).toContain('a held-up loop later regressed')
  expect(document.querySelector('[data-focus^="withdraw:"]')).toBeNull()
  expect(document.querySelector('[data-focus^="keep:"]')).toBeNull()
})

it('keeps a stored choice for its cohort only', async () => {
  const { loops: cohort, recommendation } = qualifiedCohort()
  loops = cohort
  storedRecommendations = [recommendation]
  storedPolicyChoices = new Map([[loopChoiceScope(REC_CONDITIONS), recommendation.policyDigest]])
  await open()
  await shows('Inactive. Nothing was changed or started')
  expect(text()).not.toContain('No longer applies')
})

it('shows the kept setup on its card and clears it explicitly', async () => {
  const { loops: cohort, recommendation } = qualifiedCohort()
  loops = cohort
  storedRecommendations = [recommendation]
  storedPolicyChoices = new Map([[loopChoiceScope(REC_CONDITIONS), recommendation.policyDigest]])
  await open()
  await shows('This setup is the kept one.')
  await click('Clear kept setup')
  await vi.waitFor(() =>
    expect(acts).toContainEqual({
      projectKey: 'folder:/work/notes',
      action: 'set-policy-choice',
      policyDigest: null,
      conditions: REC_CONDITIONS
    })
  )
})

it('lets a stale card clear the choice that blocks a different setup', async () => {
  const { loops: cohort, recommendation } = qualifiedCohort()
  loops = cohort.map((loop, index) => (index === 0 ? { ...loop, laterProblem: true } : loop))
  storedRecommendations = [recommendation]
  storedPolicyChoices = new Map([[loopChoiceScope(REC_CONDITIONS), 'f'.repeat(64)]])
  await open()
  await shows('No longer applies:')
  await shows('A setup is kept for this cohort.')
  await click('Clear kept setup')
  await vi.waitFor(() =>
    expect(acts).toContainEqual({
      projectKey: 'folder:/work/notes',
      action: 'set-policy-choice',
      policyDigest: null,
      conditions: REC_CONDITIONS
    })
  )
})

it('says why a withdrawn setup cannot be recommended again', async () => {
  const { loops: cohort } = qualifiedCohort()
  loops = cohort
  await open()
  answer = () => ({ ok: false, reasons: [{ code: 'loop_policy_withdrawn', subject: null }] })
  await click('Request a recommendation')
  await vi.waitFor(() => expect(said).toContain('this setup was withdrawn'))
})

it('pins a candidate and shows its paired run and derived comparison', async () => {
  const { loops: cohort, recommendation } = qualifiedCohort()
  loops = cohort
  storedRecommendations = [recommendation]
  const [baseline] = recommendation.alternatives
  if (!baseline) {
    throw new Error('expected a baseline alternative')
  }
  const built = buildLoopPolicyCandidate({
    projectKey: 'folder:/work/notes',
    recommendation,
    baselinePolicyDigest: baseline.policyDigest,
    freeze: {
      freezeId: 'freeze-render-1',
      number: 1,
      members: [
        { caseKey: 'case-a', revision: 1, digest: 'c'.repeat(64), partition: 'validation' },
        { caseKey: 'case-b', revision: 1, digest: 'd'.repeat(64), partition: 'validation' }
      ],
      shortfalls: []
    },
    partition: 'validation',
    scoring: { id: 'outcome-rule', revision: 1, digest: RULE_DIGEST },
    limits: {
      currency: 'USD',
      costMicros: 5_000_000,
      activeMs: 3_600_000,
      trialTimeoutMs: 1_800_000,
      maximumRepairs: 0
    },
    minimumUnits: 1,
    author: { kind: 'user', id: 'owner' },
    reviewer: {
      actor: { kind: 'user', id: 'owner' },
      decisionId: 'owner-review-render',
      decidedAt: LOOP_START,
      expiresAt: LOOP_START + 86_400_000
    },
    now: LOOP_START,
    loops: cohort,
    isHistoryComplete: true,
    familyOf: storedFamilyOf,
    familyDigest: FAMILY_DIGEST,
    ruleDigest: RULE_DIGEST,
    withdrawnScopes: [],
    selectedPolicyDigest: null
  })
  if (!built.ok) {
    throw new Error(`expected a candidate, got ${JSON.stringify(built.reasons)}`)
  }
  const candidate = built.candidate
  storedCandidates = [candidate]
  const baselineSummary = cohort.find(
    (loop) => loop.summary?.policy.sessionPolicy === 'continue'
  )?.summary
  if (!baselineSummary) {
    throw new Error('expected a continue-policy baseline loop')
  }
  const run = createLoopPairedRun({
    runId: 'looprun-render-1',
    candidate,
    candidateDigest: loopPolicyCandidateDigest(candidate),
    datasetExperimentId: 'experiment-render-1',
    cases: candidate.cases.map((pinnedCase, index) => ({ ...pinnedCase, taskId: `task-${index}` })),
    baselinePolicy: loopArmPolicySchema.parse(policyOf(baselineSummary)),
    candidatePolicy: loopArmPolicySchema.parse(candidate.policy),
    now: LOOP_START
  })
  const comparison = loopPairedComparisonSchema.parse({
    version: 1,
    kind: 'loop-paired-comparison',
    isActive: false,
    adoption: 'none',
    runId: run.runId,
    candidateDigest: run.candidateDigest,
    projectKey: 'folder:/work/notes',
    derivedAt: LOOP_START,
    pairs: [
      {
        caseKey: 'case-a',
        baseline: {
          status: 'failed',
          hiddenTestsPassed: false,
          constraints: [{ status: 'failed' }],
          costMicros: 100,
          durationMs: 10,
          overLimit: false
        },
        candidate: {
          status: 'passed',
          hiddenTestsPassed: true,
          constraints: [{ status: 'passed' }],
          costMicros: 100,
          durationMs: 10,
          overLimit: false
        },
        omittedReason: null
      }
    ],
    summary: {
      plannedPairs: 2,
      completePairs: 1,
      omittedPairs: 1,
      baselinePassed: 0,
      candidatePassed: 1,
      baselineTimeouts: 0,
      candidateTimeouts: 0,
      overLimitAttempts: 0
    }
  })
  await open()
  await shows(t('loops.candHeading'))
  // Limits wording is exact and honest: owner-stated, not enforced, validation
  // only, and the minimum completes pairs rather than qualifying anything.
  await shows('owner-stated and not enforced')
  await shows('Validation cases only')
  expect(text()).not.toContain('measured holdout')
  expect(text()).not.toContain('measured')
  const fillPrep = (suffix: string, value: string) => {
    const input = document.querySelector(`input[id^="prep-${suffix}-"]`)
    if (input) {
      Object.defineProperty(input, 'value', { value, configurable: true })
    }
  }
  fillPrep('cost', '5')
  fillPrep('minutes', '60')
  fillPrep('repairs', '0')
  fillPrep('minimum', '1')
  fillPrep('decision', 'owner-review-render')
  fillPrep('days', '30')
  await click(t('loops.candPrepare'))
  // The UI-produced payload carries no caller-invented constraints: required
  // checks are derived server-side from the pinned cases (see command tests).
  await vi.waitFor(() =>
    expect(
      acts.some(
        (item) =>
          typeof item === 'object' &&
          item !== null &&
          'action' in item &&
          item.action === 'prepare-loop-candidate'
      )
    ).toBe(true)
  )
  const prepareAct = acts.find(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      'action' in item &&
      item.action === 'prepare-loop-candidate'
  )
  expect(prepareAct).not.toHaveProperty('criticalConstraints')
  await vi.waitFor(() =>
    expect(acts).toContainEqual(
      expect.objectContaining({
        action: 'prepare-loop-candidate',
        projectKey: 'folder:/work/notes',
        minimumUnits: 1,
        reviewerDecisionId: 'owner-review-render',
        limits: expect.objectContaining({
          currency: 'USD',
          costMicros: 5_000_000,
          activeMs: 3_600_000,
          trialTimeoutMs: 3_600_000,
          maximumRepairs: 0
        })
      })
    )
  )
  await click(t('loops.pairedStart'))
  await vi.waitFor(() =>
    expect(acts).toContainEqual(
      expect.objectContaining({
        action: 'start-loop-paired-run',
        candidateDigest: loopPolicyCandidateDigest(candidate)
      })
    )
  )
  // With a run open, no second Start is offered for the same candidate.
  storedRuns = [run]
  storedFoldersByRun = {
    [run.runId]: [
      { workspaceId: 'ws-1', arm: 'candidate', caseKey: 'case-a', path: '/tmp/attempts/ws-1' }
    ]
  }
  await open()
  await shows(t('loops.pairedHeading'))
  await shows(t('loops.pairedAbandon'))
  expect(
    [...document.querySelectorAll('button')].map((button) => button.textContent)
  ).not.toContain(t('loops.pairedStart'))
  const endedSelect = document.getElementById('take-ended-ws-1')
  if (endedSelect) {
    Object.defineProperty(endedSelect, 'value', { value: 'answered', configurable: true })
  }
  await click(t('loops.pairedTake'))
  await vi.waitFor(() =>
    expect(acts).toContainEqual(
      expect.objectContaining({
        action: 'take-loop-attempt',
        runId: run.runId,
        workspaceId: 'ws-1',
        ended: 'answered',
        durationMs: null,
        spendMicros: null,
        isNewSession: false
      })
    )
  )
  await click(t('loops.pairedAbandon'))
  await vi.waitFor(() =>
    expect(acts).toContainEqual(
      expect.objectContaining({
        action: 'abandon-loop-attempt',
        runId: run.runId,
        workspaceId: 'ws-1'
      })
    )
  )
  await click(t('loops.pairedDerive'))
  await vi.waitFor(() =>
    expect(acts).toContainEqual(
      expect.objectContaining({ action: 'derive-loop-comparison', runId: run.runId })
    )
  )
  await click(t('loops.pairedDerive'))
  await vi.waitFor(() =>
    expect(
      acts.filter(
        (item) =>
          typeof item === 'object' &&
          item !== null &&
          'action' in item &&
          item.action === 'derive-loop-comparison'
      )
    ).toHaveLength(2)
  )
  // Completed runs offer no new work: Open, Score and Derive buttons are gone,
  // while the immutable comparison itself remains readable.
  storedComparisons = [comparison]
  await open()
  await shows(
    t('loops.pairedResult', {
      complete: 1,
      planned: 2,
      candidatePassed: 1,
      baselinePassed: 0,
      omitted: 1
    })
  )
  const completedLabels = [...document.querySelectorAll('button')].map(
    (button) => button.textContent
  )
  expect(completedLabels).not.toContain(t('loops.pairedOpen'))
  expect(completedLabels).not.toContain(t('loops.pairedScore'))
  expect(completedLabels).not.toContain(t('loops.pairedDerive'))
  expect(completedLabels).not.toContain(t('loops.pairedAbandonRun'))
  // Newer runs never cut off one that still has a folder, and it stays over although its own
  // comparison is cut off.
  const newer = Array.from({ length: 7 }, (_, index) => `looprun-newer-${index}`)
  storedRuns = [run, ...newer.map((runId) => ({ ...run, runId, createdAt: LOOP_START + 1 }))]
  storedComparisons = [
    comparison,
    ...newer.map((runId) => ({ ...comparison, runId, derivedAt: LOOP_START + 1 }))
  ]
  await open()
  await shows('/tmp/attempts/ws-1')
  const labels = [...document.querySelectorAll('button')].map((button) => button.textContent)
  expect(labels).toContain(t('loops.pairedAbandon'))
  expect(labels).toContain(t('loops.pairedStart'))
  expect(labels).not.toContain(t('loops.pairedDerive'))
  storedComparisons = [comparison]
  // An invalid run (drifted arm setup) shows cleanup instead of folders: the
  // panel offers abandoning the run itself and exposes no folder path.
  storedRuns = [
    { ...run, arms: { ...run.arms, baseline: { ...run.arms.baseline, steps: ['bogus'] } } }
  ]
  await open()
  await shows(t('loops.pairedAbandonRun'))
  expect(text()).not.toContain('/tmp/attempts/ws-1')
  await click(t('loops.pairedAbandonRun'))
  await vi.waitFor(() =>
    expect(acts).toContainEqual(
      expect.objectContaining({ action: 'abandon-loop-paired-run', runId: run.runId })
    )
  )
})
