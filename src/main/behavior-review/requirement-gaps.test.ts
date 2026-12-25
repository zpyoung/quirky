import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { analyzerStandIn } from './analyzer-stand-in.test-fixture'
import type { BehaviorComparison } from './behavior-comparison'
import { BehaviorReviews, type ReviewRequest } from './behavior-reviews'

const desktop = { kind: 'desktop' as const, subject: 'desktop' }
const phone = { kind: 'paired-device' as const, subject: 'phone' }
const START = Date.parse('2026-12-12T14:02:00Z')

function gaps(over: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    complete: true,
    verification: { state: 'read', hasResults: true, asOfMs: START, workspaceRead: 'yes' },
    counts: { requirements: { total: 2, planned: 2, verified: 2, contradicted: 0 } },
    requirements: {},
    obligations: [],
    changes: {},
    compared: { complete: true, unlinked: { count: 0, ids: [] } },
    cursor: null,
    ...over
  }
}

function pinned(over: Partial<BehaviorComparison> = {}): ReviewRequest {
  return {
    key: 'pair',
    projectKey: 'project:app',
    comparison: {
      workspaceId: 'worktree:app',
      versions: { basis: 'pinned-trees', pins: { before: () => 'before', after: () => 'after' } },
      paths: ['src/client.ts'],
      folder: null,
      ...over
    }
  }
}

type Answer = (input: Record<string, unknown>, call: number) => unknown

function reviewing(find_verification_gaps?: Answer, asked: ReviewRequest = pinned()) {
  const analyzer = analyzerStandIn({
    ...(find_verification_gaps ? { find_verification_gaps } : {}),
    saved_indexes: () => ({
      baseline: { generationId: 'old', complete: true, publishedAt: 1 },
      current: { generationId: 'new', complete: true, publishedAt: 50 }
    })
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  const read = (reader: Parameters<BehaviorReviews['read']>[1] = desktop) =>
    reviews.read(asked, reader, { start: true })
  return {
    analyzer,
    read,
    /** The first answer that has the comparison, whatever is known about requirements by then. */
    async compared() {
      await read()
      return vi.waitFor(async () => {
        const state = await read()
        expect(state.state).toBe('ready')
        return state
      })
    },
    results: async (reader?: typeof desktop | typeof phone) => {
      const state = await read(reader)
      return state.state === 'ready' ? (state.requirements ?? null) : state.state
    },
    questions: () => analyzer.asked.filter(({ name }) => name === 'find_verification_gaps')
  }
}

/** Answers each question only when the test says so. */
function held() {
  const open: { resolve: (answer: unknown) => void; reject: (error: Error) => void }[] = []
  return {
    open,
    answer: () =>
      new Promise((resolve, reject) => {
        open.push({ resolve, reject })
      })
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: START, shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
})

it('hands out the comparison while the requirements are still being read, and adds them after', async () => {
  const { open, answer } = held()
  const { compared, results, questions } = reviewing(answer)
  expect(await compared()).toMatchObject({
    review: { changes: [{ id: 'c1' }] },
    requirements: { state: 'reading', text: 'Requirement results are still being read.' }
  })
  await results()
  // Nobody starts a second one beside it.
  expect(questions()).toEqual([
    {
      name: 'find_verification_gaps',
      input: {
        workspaceId: 'worktree:app',
        generationId: 'index of after',
        before: { generationId: 'index of before' },
        show: 'changed'
      }
    }
  ])
  open[0]!.resolve(gaps())
  await vi.waitFor(async () =>
    expect(await results()).toMatchObject({ state: 'ready', findings: { checkedAtMs: START } })
  )
  expect(questions()).toHaveLength(1)
})

it('reads them again only when somebody asks, and never shows an old result', async () => {
  const { open, answer } = held()
  const { compared, results, questions } = reviewing(answer)
  await compared()
  await vi.advanceTimersByTimeAsync(4_000)
  open[0]!.resolve(gaps())
  await vi.advanceTimersByTimeAsync(0)

  // It took 4 s, so the next one is due after 40 s.
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await results()).toMatchObject({ state: 'ready' })
  expect(questions()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(questions()).toHaveLength(1)
  expect(await results()).toMatchObject({ state: 'ready' })
  expect(questions()).toHaveLength(2)

  await vi.advanceTimersByTimeAsync(80_000)
  expect(await results()).toMatchObject({ state: 'reading' })
  open[1]!.reject(new Error('The operation timed out'))
  await vi.advanceTimersByTimeAsync(0)
  expect(await results()).toMatchObject({
    state: 'failed',
    text: 'Requirement results couldn’t be read.'
  })
})

it.each([
  ['refusal', new Error('scope_denied'), null],
  ['timeout', new Error('timed out'), expect.objectContaining({ state: 'failed' })],
  ['answer', gaps(), expect.objectContaining({ state: 'ready' })]
])('tells a reader without a grant nothing, also when a read ends in %s', async (_, end, left) => {
  const { open, answer } = held()
  const { analyzer, compared, read, results } = reviewing(answer)
  await compared()
  const refused = { state: 'unavailable', reason: 'not-enabled' }
  const revoke = () => analyzer.check.mockRejectedValueOnce(new Error('scope_denied'))
  revoke()
  expect(await read(phone)).toEqual(refused)
  const [first] = open
  if (end instanceof Error) {
    first?.reject(end)
  } else {
    first?.resolve(end)
  }
  await vi.advanceTimersByTimeAsync(0)
  revoke()
  expect(await read(phone)).toEqual(refused)
  // The owner still has the comparison, with only what that read said.
  expect(await results()).toEqual(left)
})

it('never goes back to reading while a slow read is repeated for somebody who polls', async () => {
  const { compared, results, questions } = reviewing(
    () => new Promise((resolve) => setTimeout(() => resolve(gaps()), 12_000))
  )
  await compared()
  await vi.advanceTimersByTimeAsync(12_000)
  for (let polls = 0; polls < 8; polls += 1) {
    expect(await results()).toMatchObject({ state: 'ready' })
    await vi.advanceTimersByTimeAsync(30_000)
  }
  expect(questions().length).toBeGreaterThan(2)
})

it('says once that an index of the comparison is gone, and does not ask again', async () => {
  const { compared, results, questions } = reviewing((_input, call) =>
    call === 0 ? gaps() : { status: 'unavailable', reason: 'generation_unavailable' }
  )
  await compared()
  await vi.waitFor(async () => expect(await results()).toMatchObject({ state: 'ready' }))
  await vi.advanceTimersByTimeAsync(30_000)
  await results()
  const gone = {
    state: 'not_indexed',
    text: 'The versions of this comparison aren’t indexed any more, so its requirement results can’t be read.'
  }
  await vi.waitFor(async () => expect(await results()).toEqual(gone))
  await vi.advanceTimersByTimeAsync(300_000)
  expect(await results()).toEqual(gone)
  expect(questions()).toHaveLength(2)
})

it('drops a result with the grant of whoever asked for the next one', async () => {
  const { compared, results } = reviewing((_input, call) => {
    if (call > 0) {
      throw new Error('scope_denied')
    }
    return gaps()
  })
  await compared()
  await vi.waitFor(async () => expect(await results()).toMatchObject({ state: 'ready' }))
  await vi.advanceTimersByTimeAsync(30_000)
  await results(phone)
  await vi.advanceTimersByTimeAsync(0)
  expect(await results()).toBeNull()
})

it.each([
  ['an analyzer that has no such answer', undefined],
  ['a workspace without an objective', { status: 'unavailable', reason: 'no_objective' }],
  ['a host without Heimdall', { status: 'unavailable', reason: 'requirements_unavailable' }]
])('leaves a review as it was for %s', async (_name, answer) => {
  const { compared, read } = reviewing(answer && (() => answer))
  await compared()
  await vi.advanceTimersByTimeAsync(0)
  expect(await read()).not.toHaveProperty('requirements')
  // Also once it is old enough to be read again.
  await vi.advanceTimersByTimeAsync(300_000)
  expect(await read()).not.toHaveProperty('requirements')
})

it('starts over once when the owner approved something else meanwhile', async () => {
  const changed = { status: 'stale', reason: 'answer_changed' }
  const { compared, results, questions } = reviewing((_input, call) =>
    call === 0 ? changed : gaps()
  )
  await compared()
  await vi.waitFor(async () => expect(await results()).toMatchObject({ state: 'ready' }))
  expect(questions()).toHaveLength(2)

  const never = reviewing(() => changed)
  await never.compared()
  await vi.waitFor(async () => expect(await never.results()).toMatchObject({ state: 'failed' }))
  expect(never.questions()).toHaveLength(2)
})

it('does not take an answer it can’t read for one without changes', async () => {
  const { compared, results } = reviewing(() => gaps({ obligations: [{ requirementId: 'R1' }] }))
  await compared()
  await vi.waitFor(async () => expect(await results()).toMatchObject({ state: 'failed' }))
})

it('compares only the named files of a folder, and says when that is not all of them', async () => {
  const asked = (paths: string[]) =>
    pinned({ versions: { basis: 'folder-captures', changedUntil: 40 }, paths })
  const few = reviewing(() => gaps(), asked(['a.ts']))
  await few.compared()
  await vi.waitFor(async () =>
    expect(await few.results()).toMatchObject({ findings: { comparedComplete: true } })
  )
  expect(few.questions()[0]?.input).toMatchObject({ paths: ['a.ts'] })

  const names = Array.from({ length: 101 }, (_, at) => `${at}.ts`)
  const many = reviewing(() => gaps(), asked(names))
  await many.compared()
  await vi.waitFor(async () =>
    expect(await many.results()).toMatchObject({
      findings: { comparedComplete: false },
      text: expect.stringContaining('Not everything was compared')
    })
  )
  expect(many.questions()[0]?.input.paths).toHaveLength(100)
})

const kept = {
  verified: false,
  contradicted: null,
  recorded: null,
  late: false,
  why: ['no_review']
}
const row = (at: number) => ({
  requirementId: `R${at}`,
  scenarioId: `SC-${at}`,
  scenario: { title: `Case ${at} ${'long '.repeat(40)}` },
  changeIds: ['c1'],
  unresolvedChangeIds: [],
  changesOmitted: 0
})

it('names eight requirements at most and counts every other one once', async () => {
  const page = (from: number, to: number, cursor: string | null) => {
    const rows = Array.from({ length: to - from }, (_, at) => row(from + at))
    return gaps({
      counts: { requirements: { total: 20, planned: 20, verified: 5, contradicted: 2 } },
      obligations: rows,
      requirements: Object.fromEntries(
        rows.map(({ requirementId }) => [
          requirementId,
          requirementId === 'R11'
            ? { ...kept, contradicted: 'missing', recorded: 'missing', why: ['not_met'] }
            : kept
        ])
      ),
      changes: { c1: { kind: 'exit_removed', symbol: 'save' } },
      cursor
    })
  }
  const { compared, results, questions } = reviewing(({ cursor }) =>
    cursor === 'next' ? page(6, 12, null) : page(0, 6, 'next')
  )
  await compared()
  await vi.waitFor(async () =>
    expect(await results()).toMatchObject({
      findings: { changedOmitted: 4, others: { contradicted: 1, unverified: 2 } }
    })
  )
  expect(questions()).toHaveLength(2)
  const found = await results()
  const lines = found && typeof found === 'object' ? found.text.split('\n') : []
  expect(lines).toHaveLength(11)
  // What a review found missing comes first, wherever it was in the approved text.
  expect(lines[1]).toMatch(
    /^R11 \(SC-11 “Case 11 .*…”\): Linked code changed here \(Early exit removed in save\)\. A review of the current files found it not met\.$/
  )
  expect(lines.at(-1)).toBe('Other requirements: 1 not met or partly met, 2 not verified.')
  expect(lines.join('\n').length).toBeLessThanOrEqual(4_000)
})
