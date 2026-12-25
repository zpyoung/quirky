import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  analyzerStandIn,
  comparison,
  CONTEXT_ID,
  retryChange
} from './analyzer-stand-in.test-fixture'
import type { BehaviorComparison } from './behavior-comparison'
import { BehaviorReviews, type ReviewRequest } from './behavior-reviews'

const desktop = { kind: 'desktop' as const, subject: 'desktop' }
const phone = { kind: 'paired-device' as const, subject: 'phone' }
const start = { start: true }

function request(key = 'pair', over: Partial<BehaviorComparison> = {}): ReviewRequest {
  return {
    key,
    projectKey: 'project:app',
    comparison: {
      workspaceId: 'worktree:app',
      versions: {
        basis: 'pinned-trees',
        pins: { before: () => `${key}-before`, after: () => `${key}-after` }
      },
      paths: ['src/client.ts'],
      folder: null,
      ...over
    }
  }
}

function folder(changedUntil: number, over: Partial<BehaviorComparison> = {}): ReviewRequest {
  return request('folder', { versions: { basis: 'folder-captures', changedUntil }, ...over })
}

async function settled(reviews: BehaviorReviews, asked: ReviewRequest) {
  await reviews.read(asked, desktop, start)
  return vi.waitFor(async () => {
    const state = await reviews.read(asked, desktop, { start: false })
    expect(state.state).not.toBe('building')
    return state
  })
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
})

it('compares the two pinned versions once for everyone who asks', async () => {
  const analyzer = analyzerStandIn()
  const reviews = new BehaviorReviews(() => analyzer.port)
  await expect(reviews.read(request(), desktop, { start: false })).resolves.toEqual({
    state: 'idle'
  })
  expect(analyzer.asked).toEqual([])
  await Promise.all([
    reviews.read(request(), desktop, start),
    reviews.read(request(), phone, start)
  ])
  const state = await settled(reviews, request())
  expect(analyzer.asked.map(({ name }) => name)).toEqual([
    'index_pinned_tree',
    'index_pinned_tree',
    'compare_behavior',
    'open_context'
  ])
  expect(analyzer.asked[2]?.input).toMatchObject({
    before: { generationId: 'index of pair-before' },
    after: { generationId: 'index of pair-after' }
  })
  expect(state).toMatchObject({
    state: 'ready',
    review: {
      basis: 'pinned-trees',
      partial: false,
      changes: [
        {
          kind: 'retry_limit_changed',
          triggers: [{ path: 'src/app.ts', symbol: 'start', name: 'load' }],
          before: { limit: { value: 3 }, conditions: ['tries < 3'] },
          after: {
            limit: null,
            passages: [{ side: 'after', path: 'src/client.ts', line: 4, endLine: 6 }]
          },
          risks: [{ claim: 'sustained_polling', delayMs: 500 }]
        }
      ]
    }
  })
  expect(state.state === 'ready' && state.summary).toContain(
    '1. Retry limit changed: load in src/client.ts. Before: Limit 3. Runs when tries < 3. After: No limit found. Runs every time.'
  )
})

it('says where the explorer shows the versions it compared', async () => {
  const analyzer = analyzerStandIn()
  const reviews = new BehaviorReviews(() => analyzer.port)
  await expect(settled(reviews, request())).resolves.toMatchObject({
    explorer: { projectKey: 'project:app', resourceId: CONTEXT_ID }
  })
  expect(analyzer.asked.at(-1)).toEqual({
    name: 'open_context',
    input: {
      kind: 'range',
      subject: 'index of pair-before..index of pair-after',
      index: { generationId: 'index of pair-after' },
      before: { generationId: 'index of pair-before' }
    }
  })
})

it.each([
  [
    'refuses the question',
    () => {
      throw new Error('invalid_argument')
    }
  ],
  ['names a place that is no comparison', () => ({ resourceId: 'worktree:other' })]
])('keeps the review of an analyzer that %s', async (_name, open_context) => {
  const analyzer = analyzerStandIn({ open_context })
  const reviews = new BehaviorReviews(() => analyzer.port)
  const state = await settled(reviews, request())
  expect(state).toMatchObject({ state: 'ready', review: { changes: [{ id: 'c1' }] } })
  expect(state).not.toHaveProperty('explorer')
})

it('checks each reader again before it hands out a kept answer', async () => {
  const analyzer = analyzerStandIn()
  const reviews = new BehaviorReviews(() => analyzer.port)
  await settled(reviews, request())
  analyzer.check.mockRejectedValueOnce(new Error('scope_denied'))
  await expect(reviews.read(request(), phone, start)).resolves.toEqual({
    state: 'unavailable',
    reason: 'not-enabled'
  })
  analyzer.check.mockResolvedValueOnce({ available: false, reason: 'incompatible' })
  await expect(reviews.read(request(), phone, start)).resolves.toEqual({
    state: 'unavailable',
    reason: 'not-enabled'
  })
  // The phone's refusal didn't cost the owner the answer.
  await expect(reviews.read(request(), desktop, { start: false })).resolves.toMatchObject({
    state: 'ready'
  })
  analyzer.check.mockRejectedValueOnce(new Error('scope_denied'))
  await expect(reviews.read(request(), desktop, start)).resolves.toEqual({
    state: 'unavailable',
    reason: 'not-granted'
  })
})

it('forgets an answer from another version of the analyzer', async () => {
  const analyzer = analyzerStandIn()
  const reviews = new BehaviorReviews(() => analyzer.port)
  await settled(reviews, request())
  analyzer.check.mockResolvedValue({ available: true, revision: 'two' })
  await expect(reviews.read(request(), desktop, { start: false })).resolves.toEqual({
    state: 'idle'
  })
})

it('keeps a failure for a while, unless the reader asks for another try', async () => {
  const analyzer = analyzerStandIn({
    compare_behavior: (_input, call) => {
      if (call === 0) {
        throw new Error('worker exited')
      }
      return comparison()
    }
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  const failed = { state: 'unavailable', reason: 'failed' }
  await expect(settled(reviews, request())).resolves.toEqual(failed)
  await expect(reviews.read(request(), desktop, start)).resolves.toEqual(failed)
  await expect(
    reviews.read(request(), desktop, { start: true, retry: true })
  ).resolves.toMatchObject({ state: 'building' })
  await expect(settled(reviews, request())).resolves.toMatchObject({ state: 'ready' })
})

it('has no answer without an analyzer', async () => {
  const reviews = new BehaviorReviews(() => null)
  await expect(reviews.read(request(), desktop, start)).resolves.toEqual({
    state: 'unavailable',
    reason: 'not-enabled'
  })
})

it('cancels a comparison that nobody asks about any more', async () => {
  const analyzer = analyzerStandIn({
    index_pinned_tree: async ({ cancel }) => {
      if (cancel) {
        return { status: 'cancelled' }
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 5_000)
      })
      return { status: 'building', phase: 'read', done: 1, total: 9 }
    }
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  await reviews.read(request(), desktop, start)
  await vi.advanceTimersByTimeAsync(6_000)
  await expect(reviews.read(request(), desktop, { start: false })).resolves.toEqual({
    state: 'building',
    phase: 'before',
    done: 1,
    total: 9
  })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(analyzer.asked.at(-1)?.input).toMatchObject({ cancel: true, pin: 'pair-before' })
  const before = analyzer.asked.length
  await vi.advanceTimersByTimeAsync(60_000)
  expect(analyzer.asked).toHaveLength(before)
  await expect(reviews.read(request(), desktop, { start: false })).resolves.toEqual({
    state: 'idle'
  })
})

it('compares only the changed folder when the whole workspace is too large', async () => {
  const analyzer = analyzerStandIn({
    index_pinned_tree: ({ within, pin }) =>
      within
        ? { status: 'ready', generationId: `${String(pin)} part`, complete: true, publishedAt: 1 }
        : { status: 'unavailable', reason: 'quota_exceeded' }
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  const asked = request('pair', { paths: ['packages/api/src/a.ts', 'packages/api/lib/b.ts'] })
  await expect(settled(reviews, asked)).resolves.toMatchObject({
    state: 'ready',
    review: { within: 'packages/api', before: { generation: 'pair-before part' } }
  })
  await expect(settled(reviews, request('wide', { paths: ['a.ts', 'b/c.ts'] }))).resolves.toEqual({
    state: 'unavailable',
    reason: 'too-large'
  })
})

it('starts over when an index went away between two questions', async () => {
  const analyzer = analyzerStandIn({
    compare_behavior: (_input, call) =>
      call === 0
        ? comparison({ status: 'unavailable', reason: 'baseline_unavailable', changes: [] })
        : comparison()
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  await expect(settled(reviews, request())).resolves.toMatchObject({ state: 'ready' })
  expect(analyzer.asked.filter(({ name }) => name === 'index_pinned_tree')).toHaveLength(4)
})

it('says that a version is gone instead of comparing another one', async () => {
  const analyzer = analyzerStandIn({
    index_pinned_tree: () => ({ status: 'unavailable', reason: 'pin_unavailable' })
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  await expect(settled(reviews, request())).resolves.toEqual({
    state: 'unavailable',
    reason: 'versions-gone'
  })
  expect(analyzer.asked.map(({ name }) => name)).toEqual(['index_pinned_tree'])
})

it('reads every page and counts what there was no room for', async () => {
  const analyzer = analyzerStandIn({
    compare_behavior: ({ cursor }) =>
      cursor
        ? comparison({ changes: [retryChange({ id: 'c2' })] })
        : comparison({
            status: 'partial',
            cursor: 'next',
            omitted: { high: 0, medium: 1, low: 2 },
            gaps: [{ reason: 'files_not_compared', count: 4 }, { reason: 'something_new' }]
          })
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  await expect(settled(reviews, request())).resolves.toMatchObject({
    review: {
      changes: [{ id: 'c1' }, { id: 'c2' }],
      omitted: 3,
      notCompared: 4,
      partial: true
    }
  })
})

it('marks a condition as cut where the analyzer left some of it out', async () => {
  const open = { op: 'truthy', left: { is: 'name', label: 'open' } }
  const ready = { op: 'truthy', left: { is: 'name', label: 'ready' } }
  const step = (condition: Record<string, unknown>, side: Record<string, unknown> = {}) => ({
    conditions: [{ kind: 'branch', runsWhen: 'holds', terms: [open, ready], ...condition }],
    citations: [],
    ...side
  })
  const analyzer = analyzerStandIn({
    compare_behavior: () =>
      comparison({
        changes: [
          retryChange({
            before: step({ join: 'any', termsOmitted: 2 }),
            after: step({ join: 'all', runsWhen: 'fails', termsOmitted: 1 })
          }),
          retryChange({
            before: step({ join: 'all' }, { conditionsOmitted: 3 }),
            after: step({ join: 'all', termsOmitted: 'some' }, { conditionsOmitted: null })
          })
        ]
      })
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  await reviews.read(request(), desktop, start)
  await expect(settled(reviews, request())).resolves.toMatchObject({
    review: {
      changes: [
        {
          before: { conditions: ['(open || ready || …)'] },
          after: { conditions: ['!(open && ready && …)'] }
        },
        {
          before: { conditions: ['open && ready', '…'] },
          after: { conditions: ['open && ready'] }
        }
      ]
    }
  })
})

it('keeps only what lies in the folder a chat runs in, named from there', async () => {
  const analyzer = analyzerStandIn({
    compare_behavior: () =>
      comparison({
        changes: [
          retryChange({ capability: { path: 'web/src/client.ts', symbol: 'load' } }),
          retryChange({ id: 'c2', capability: { path: 'api/server.ts', symbol: 'serve' } })
        ]
      })
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  const state = await settled(reviews, request('pair', { folder: 'web' }))
  expect(analyzer.asked[0]?.input).toMatchObject({ within: 'web' })
  expect(JSON.stringify(state)).not.toContain('api/server.ts')
  expect(state).toMatchObject({ review: { changes: [{ capability: { path: 'src/client.ts' } }] } })
})

const capture = (generationId: string, publishedAt: number) => ({
  generationId,
  complete: true,
  publishedAt
})

it('compares two captures of a folder by the turn’s own files, always as a partial answer', async () => {
  const analyzer = analyzerStandIn({
    saved_indexes: () => ({ baseline: capture('old', 5), current: capture('new', 50) })
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  const paths = ['app/package.json', 'tools/package.json', 'app/src/client.ts']
  await expect(settled(reviews, folder(40, { paths }))).resolves.toMatchObject({
    state: 'ready',
    review: {
      basis: 'folder-captures',
      partial: true,
      before: { generation: 'old', capturedAt: 5 },
      after: { generation: 'new', capturedAt: 50 }
    }
  })
  expect(analyzer.asked.map(({ name }) => name)).toEqual([
    'saved_indexes',
    'compare_behavior',
    'open_context'
  ])
  expect(analyzer.asked[1]?.input).toMatchObject({ paths })
  // The explorer compares again, and may not show what else changed in the folder.
  expect(analyzer.asked[2]?.input).toMatchObject({ paths })
})

it('has nothing to say about a folder whose last capture is older than the turn', async () => {
  const analyzer = analyzerStandIn({
    saved_indexes: () => ({ baseline: capture('old', 5), current: capture('new', 30) })
  })
  const reviews = new BehaviorReviews(() => analyzer.port)
  await expect(settled(reviews, folder(40))).resolves.toEqual({
    state: 'unavailable',
    reason: 'no-versions'
  })
  expect(analyzer.asked.map(({ name }) => name)).toEqual(['saved_indexes'])
})
