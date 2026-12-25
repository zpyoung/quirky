import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { analyzerStandIn } from './analyzer-stand-in.test-fixture'
import { BehaviorReviews, type ReviewRequest } from './behavior-reviews'

const desktop = { kind: 'desktop' as const, subject: 'desktop' }
const phone = { kind: 'paired-device' as const, subject: 'phone' }
const COMMIT = '9c8b7a6'.padEnd(40, '0')
const GAPS = {
  status: 'ok',
  complete: true,
  verification: { state: 'read', hasResults: true, asOfMs: 1, workspaceRead: 'yes' },
  counts: { requirements: { total: 2, planned: 2, verified: 2, contradicted: 0 } },
  requirements: {},
  obligations: [],
  changes: {},
  compared: { complete: true, unlinked: { count: 1, ids: ['c1'] } },
  cursor: null
}
const GAP_LINE = '1 change here isn’t linked to any requirement.'
const RUN_LINE =
  'Recorded run ci-4821 (ci) says it used the new version. In it, sendAgentPrompt completed 2 times for one operation; the spans don’t show whether each one had the effect. SC-1 “A prompt is sent once” expects once. This is one occurrence, not a verdict.'

function finding({
  title = 'A prompt is sent once',
  about = 'this_index',
  completions = 2,
  ...run
}: Record<string, unknown> = {}) {
  return {
    scenarioId: 'SC-1',
    expected: { title },
    observed: {
      run: { approvalId: 'seen', run: 'ci-4821', environment: 'ci', about, ...run },
      place: { path: 'src/send.ts', symbol: 'sendAgentPrompt' },
      completions
    }
  }
}

/** Runs that name a version nobody indexed, by what they name. */
function unindexed(...digests: string[]) {
  return {
    insufficient: digests.map((_, at) => ({
      reason: 'build_not_indexed',
      approvalId: `old-${at}`
    })),
    runs: digests.map((digest, at) => ({
      approvalId: `old-${at}`,
      build: { kind: 'commit', digest }
    }))
  }
}

const drift = (over: Record<string, unknown> = {}) => ({
  status: 'ok',
  observed: 'runs',
  scenarios: [unindexed()],
  findings: [finding()],
  omitted: { scenarios: 0, runs: 0, findings: 0 },
  ...over
})
const standing = (states: Record<string, string>) => ({
  status: 'ok',
  approvals: Object.entries(states).map(([approvalId, state]) => ({ approvalId, state }))
})

const told = z.object({ text: z.string(), findings: z.array(z.unknown()), omitted: z.number() })

const REQUEST: ReviewRequest = {
  key: 'pair',
  projectKey: 'project:app',
  comparison: {
    workspaceId: 'worktree:app',
    versions: { basis: 'pinned-trees', pins: { before: () => 'before', after: () => 'after' } },
    paths: ['src/client.ts'],
    folder: null
  }
}

/** A review whose verdicts and runs were both read, and what each later reader learns. */
async function reviewed(answers: Parameters<typeof analyzerStandIn>[0] = {}) {
  const status = vi.fn<() => unknown>(() =>
    standing({ seen: 'active', 'old-0': 'stopped', 'old-1': 'active' })
  )
  const analyzer = analyzerStandIn({
    find_verification_gaps: () => GAPS,
    find_behavior_drift: () => drift(),
    observation_status: () => status(),
    ...answers
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  const read = (reader: typeof desktop | typeof phone = desktop) =>
    reviews.read(REQUEST, reader, { start: true })
  const requirements = async (reader?: typeof desktop | typeof phone) => {
    const state = await read(reader)
    return state.state === 'ready' ? (state.requirements ?? null) : state.state
  }
  await read()
  await vi.waitFor(async () => {
    expect(await requirements()).not.toMatchObject({ state: 'reading' })
    expect(await read()).toMatchObject({ state: 'ready' })
  })
  return { analyzer, status, read, requirements }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
})

it('adds what runs of the two versions show, and says whose version is missing', async () => {
  const { analyzer, requirements } = await reviewed({
    find_behavior_drift: () =>
      drift({
        scenarios: [unindexed(COMMIT)],
        findings: [finding(), finding({ about: 'before', run: 'ci-1' })]
      })
  })
  const found = await requirements(phone)
  expect(found).toMatchObject({
    text: expect.stringContaining(GAP_LINE),
    observed: { findings: [{ side: 'after' }, { side: 'before' }], missingCommit: '9c8b7a6' }
  })
  expect(found).toHaveProperty(
    'observed.text',
    [
      RUN_LINE,
      RUN_LINE.replace('ci-4821', 'ci-1').replace('the new version', 'the old version'),
      '1 recorded run couldn’t be compared: commit 9c8b7a6 isn’t indexed.'
    ].join('\n')
  )
  // Whoever reads it learns nothing that leads back to a run.
  expect(JSON.stringify(found)).not.toMatch(/seen|old-0/)
  expect(analyzer.asked.filter(({ name }) => name === 'find_behavior_drift')).toEqual([
    {
      name: 'find_behavior_drift',
      input: {
        workspaceId: 'worktree:app',
        generationId: 'index of after',
        before: { generationId: 'index of before' },
        runsOnly: true
      }
    }
  ])
})

it.each([
  ['was erased', { seen: 'erased' }],
  ['is gone', { other: 'active' }]
])('has no word about a run that %s, also for the first read of another device', async (_, end) => {
  const { requirements, status } = await reviewed()
  expect(await requirements()).toHaveProperty('observed.text', RUN_LINE)
  status.mockReturnValueOnce(standing(end))
  const first = await requirements(phone)
  expect(first).toMatchObject({ text: expect.stringContaining(GAP_LINE) })
  expect(first).not.toHaveProperty('observed')
  // The host kept nothing of it that a later answer could bring back.
  expect(await requirements()).not.toHaveProperty('observed')
})

it('leaves the runs out of an answer when nobody says in time that they are still there', async () => {
  const { requirements, status } = await reviewed()
  status.mockReturnValueOnce(new Promise(() => {}))
  const late = requirements()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await late).toMatchObject({ text: expect.stringContaining(GAP_LINE) })
  expect(await late).not.toHaveProperty('observed')
  status.mockRejectedValueOnce(new Error('timed out'))
  expect(await requirements()).not.toHaveProperty('observed')
  expect(await requirements()).toHaveProperty('observed.text', RUN_LINE)
})

it('answers nothing when the grant ends while it asks about the runs', async () => {
  const { analyzer, read, status } = await reviewed()
  status.mockImplementationOnce(() => {
    analyzer.check.mockRejectedValueOnce(new Error('scope_denied'))
    return standing({ seen: 'active' })
  })
  expect(await read(phone)).toEqual({ state: 'unavailable', reason: 'not-enabled' })
})

const unavailable = { status: 'unavailable', reason: 'limit_reached' }
it.each<[string, () => unknown]>([
  ['a third version', () => drift({ findings: [finding({ about: 'another_version' })] })],
  ['no run', () => drift({ observed: 'none', findings: [] })],
  ['an analyzer that gave up', () => unavailable],
  ['an analyzer that failed', () => Promise.reject(new Error('timed out'))],
  ['an answer nobody can read', () => ({ status: 'ok' })]
])('keeps the verdicts as they were beside %s', async (_name, find_behavior_drift) => {
  const { analyzer, requirements } = await reviewed({ find_behavior_drift })
  const found = await requirements()
  expect(found).toMatchObject({ state: 'ready', text: expect.stringContaining(GAP_LINE) })
  expect(found).not.toHaveProperty('observed')
  expect(analyzer.asked.map(({ name }) => name)).not.toContain('observation_status')
})

it('keeps the verdicts of an analyzer that has no such question', async () => {
  const { requirements } = await reviewed({ find_behavior_drift: undefined })
  expect(await requirements()).toMatchObject({ text: expect.stringContaining(GAP_LINE) })
})

it('drops the verdicts as well when the grant is gone by the second question', async () => {
  const { requirements } = await reviewed({
    find_behavior_drift: () => Promise.reject(new Error('scope_denied'))
  })
  expect(await requirements()).toBeNull()
})

it('fits the longest names beside the verdicts and counts what it leaves out', async () => {
  const long = 'long '.repeat(60)
  const findings = [2, 3, 4, 5].map((completions) =>
    finding({ title: long, run: long, environment: long, completions })
  )
  const { requirements } = await reviewed({
    find_behavior_drift: () =>
      // The last one reads like the one before it, about another operation of the same run.
      drift({ findings: [...findings, findings[0]], omitted: { findings: 1 } })
  })
  const found = await requirements()
  expect(found).toMatchObject({ text: expect.stringContaining(GAP_LINE) })
  const { observed } = z.object({ observed: told }).parse(found)
  expect(observed.text.length).toBeLessThanOrEqual(1_500)
  expect(observed.findings.length + observed.omitted).toBe(6)
  expect(observed.text).toContain(`More findings in recorded runs: ${observed.omitted}.`)
})

it('shows no path of the host, and names no commit when runs used several', async () => {
  const { requirements } = await reviewed({
    find_behavior_drift: () =>
      drift({
        scenarios: [unindexed(COMMIT, 'f'.repeat(40))],
        findings: [finding({ title: 'Keep /Users/ada/notes.txt' })]
      })
  })
  const found = await requirements()
  expect(found).toHaveProperty(
    'observed.text',
    expect.stringMatching(
      /“Keep \[redacted-path\]”[^]*\n2 recorded runs couldn’t be compared: their versions aren’t indexed\.$/
    )
  )
  expect(found).not.toHaveProperty('observed.missingCommit')
  expect(JSON.stringify(found)).not.toContain('/Users/')
})
