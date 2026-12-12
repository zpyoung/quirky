import { afterEach, expect, it, vi } from 'vitest'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { ChatReviewNotice } from '../../../shared/native-chat-review'
import { getPRForBranch } from '../../github/client'
import { getPRByNumber } from '../../github/client/lookup/pr-number-lookup'
import type { PullRequestLookupData } from '../../github/client/lookup/pull-request-lookup-data'
import { getPRChecksViaRestFallback } from '../../github/client/check/get-pr-checks'
import { ChatReviewCards } from './chat-review-cards'

vi.mock('../../github/client', () => ({ getPRForBranch: vi.fn() }))
vi.mock('../../github/client/check/get-pr-checks', () => ({ getPRChecksViaRestFallback: vi.fn() }))
vi.mock('../../github/github-api-repository', () => ({
  resolveGitHubRepoExecution: async () => ({ ownerRepo: FORGE, ghOptions: {} })
}))

vi.mock('../../github/client/lookup/pr-number-lookup', function () {
  return { getPRByNumber: vi.fn() }
})
const FORGE = { host: 'github.com', owner: 'owner', repo: 'repo' }
const HEAD = '048c721'.padEnd(40, '0')
const PUSH = { remote: FORGE, branch: 'topic', headPrefix: HEAD.slice(0, 7) }
const PR: PRInfo = {
  number: 42,
  title: 'Fix dates',
  state: 'open',
  url: 'https://github.com/owner/repo/pull/42',
  checksStatus: 'pending',
  updatedAt: '2026-12-09T00:00:00Z',
  mergeable: 'MERGEABLE',
  headRefName: 'topic',
  headRepo: FORGE,
  headSha: HEAD
}
const PR_LOOKUP: PullRequestLookupData = {
  number: PR.number,
  title: PR.title,
  state: PR.state,
  url: PR.url,
  statusCheckRollup: [],
  checksUnavailable: true,
  updatedAt: PR.updatedAt,
  mergeable: PR.mergeable,
  headRefName: 'topic',
  headRefOid: HEAD
}

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.resetAllMocks()
})

function recorded(producerId?: string, sessionId = 'session-1', producerInvocation?: string) {
  const notices: ChatReviewNotice[] = []
  const mergedPublishes: string[] = []
  const context = {
    sessionId,
    directory: '/workspace',
    current: () => true,
    publish: async (_key: string, notice: ChatReviewNotice) => {
      notices.push(notice)
    },
    onMerged() {
      mergedPublishes.push(producerId ?? '')
    }
  }
  return {
    notices,
    mergedPublishes,
    context:
      producerId === undefined
        ? context
        : {
            ...context,
            producerId,
            ...(producerInvocation === undefined ? {} : { producerInvocation })
          }
  }
}

it('does not show a verdict until the pushed commit has finished', async () => {
  vi.useFakeTimers()
  vi.mocked(getPRForBranch).mockResolvedValue(PR)
  vi.mocked(getPRChecksViaRestFallback).mockImplementation(async (_repo, head) =>
    head === HEAD
      ? [{ name: 'build', url: null, status: 'completed', conclusion: 'success' }]
      : [{ name: 'build', url: null, status: 'completed', conclusion: 'failure' }]
  )
  vi.mocked(getPRChecksViaRestFallback).mockResolvedValueOnce([
    { name: 'build', url: null, status: 'completed', conclusion: 'failure' },
    { name: 'tests', url: null, status: 'in_progress', conclusion: null }
  ])
  const cards = new ChatReviewCards()
  const { notices, context } = recorded()

  await cards.record({ opened: [], pushes: [PUSH] }, context)
  await vi.advanceTimersToNextTimerAsync()
  expect(notices).toEqual([])
  await vi.advanceTimersToNextTimerAsync()
  expect(notices).toMatchObject([{ kind: 'checks', head: HEAD, verdict: 'passed' }])
})

it.each([
  { ...PUSH, remote: { ...FORGE, owner: 'different-fork' } },
  { ...PUSH, remote: { ...FORGE, host: 'different-forge.example' } },
  { ...PUSH, headPrefix: 'abcdef0' }
])('does not claim CI for a push on a different ref identity', async (push) => {
  vi.useFakeTimers()
  vi.mocked(getPRForBranch).mockResolvedValue(PR)
  vi.mocked(getPRChecksViaRestFallback).mockResolvedValue([
    { name: 'build', url: null, status: 'completed', conclusion: 'success' }
  ])
  const { notices, context } = recorded()
  await new ChatReviewCards().record({ opened: [], pushes: [push] }, context)
  await vi.runOnlyPendingTimersAsync()
  expect(notices).toEqual([])
})

it('stamps only the producing child when its verified review already merged', async function () {
  vi.mocked(getPRByNumber).mockResolvedValue({ ...PR_LOOKUP, state: 'merged', headRefOid: HEAD })
  const cards = new ChatReviewCards()
  const { notices, mergedPublishes, context } = recorded('child-1')

  await cards.record(
    {
      opened: [
        {
          provider: 'github',
          number: 42,
          slug: { owner: 'owner', repo: 'repo' },
          url: PR.url
        }
      ],
      pushes: []
    },
    context
  )

  expect(notices).toMatchObject([{ kind: 'opened' }])
  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(true)
  expect(cards.hasMergedProducer('session-1', 'child-2')).toBe(false)
  expect(mergedPublishes).toEqual(['child-1'])
})

it('stamps the producing child at once when its verified push is already merged', async function () {
  vi.mocked(getPRForBranch).mockResolvedValue({ ...PR, state: 'merged' })
  const cards = new ChatReviewCards()
  const { notices, context } = recorded('child-1')

  await cards.record({ opened: [], pushes: [PUSH] }, context)

  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(true)
  expect(notices).toEqual([])
})

it('does not stamp a merged push on a different remote owner', async function () {
  vi.useFakeTimers()
  vi.mocked(getPRForBranch).mockResolvedValue({
    ...PR,
    state: 'merged',
    headRepo: { ...FORGE, owner: 'different-fork' }
  })
  const cards = new ChatReviewCards()
  const { notices, context } = recorded('child-1')

  await cards.record({ opened: [], pushes: [PUSH] }, context)
  await vi.runOnlyPendingTimersAsync()

  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(false)
  expect(notices).toEqual([])
})

it('stamps the producing child when the poll sees the review merge after checks pass', async function () {
  vi.useFakeTimers()
  vi.mocked(getPRForBranch).mockResolvedValue(PR)
  vi.mocked(getPRByNumber)
    .mockResolvedValueOnce({ ...PR_LOOKUP, headRefOid: 'f'.repeat(40) })
    .mockResolvedValue({ ...PR_LOOKUP, state: 'merged', headRefOid: HEAD })
  vi.mocked(getPRChecksViaRestFallback).mockResolvedValue([
    { name: 'build', url: null, status: 'completed', conclusion: 'success' }
  ])
  const cards = new ChatReviewCards()
  const { notices, mergedPublishes, context } = recorded('child-1')

  await cards.record({ opened: [], pushes: [PUSH] }, context)
  await vi.advanceTimersToNextTimerAsync()
  expect(notices).toMatchObject([{ kind: 'checks', verdict: 'passed' }])
  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(false)
  await vi.advanceTimersToNextTimerAsync()

  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(true)
  expect(cards.hasMergedProducer('session-1', 'child-2')).toBe(false)
  expect(mergedPublishes).toEqual(['child-1'])
})

it('does not stamp a same-id child in another session', async function () {
  vi.mocked(getPRForBranch).mockResolvedValue({ ...PR, state: 'merged' })
  const cards = new ChatReviewCards()

  await cards.record({ opened: [], pushes: [PUSH] }, recorded('child-1', 'session-1').context)
  await cards.record({ opened: [], pushes: [PUSH] }, recorded('child-1', 'session-2').context)

  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(true)
  expect(cards.hasMergedProducer('session-2', 'child-1')).toBe(true)
  expect(cards.hasMergedProducer('session-3', 'child-1')).toBe(false)
})

it('does not stamp when two invocations of one producer merged', async function () {
  vi.mocked(getPRForBranch).mockResolvedValue({ ...PR, state: 'merged' })
  const cards = new ChatReviewCards()

  await cards.record(
    { opened: [], pushes: [PUSH] },
    recorded('child-1', 'session-1', 'attempt:1').context
  )
  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(true)

  await cards.record(
    { opened: [], pushes: [PUSH] },
    recorded('child-1', 'session-1', 'attempt:2').context
  )
  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(false)
})

it('does not stamp when the producing session went stale during lookup', async function () {
  vi.mocked(getPRByNumber).mockResolvedValue({ ...PR_LOOKUP, state: 'merged', headRefOid: HEAD })
  const cards = new ChatReviewCards()
  const { mergedPublishes, context } = recorded('child-1')
  let checks = 0
  const stale = {
    ...context,
    current: () => {
      checks += 1
      return checks === 1
    }
  }

  await cards.record(
    {
      opened: [
        {
          provider: 'github',
          number: 42,
          slug: { owner: 'owner', repo: 'repo' },
          url: PR.url
        }
      ],
      pushes: []
    },
    stale
  )

  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(false)
  expect(mergedPublishes).toEqual([])
})

it('does not stamp a GitLab review opened without a verified lookup', async function () {
  const cards = new ChatReviewCards()
  const { notices, context } = recorded('child-1')

  await cards.record(
    {
      opened: [
        {
          provider: 'gitlab',
          number: 7,
          url: 'https://gitlab.example.com/owner/repo/-/merge_requests/7'
        }
      ],
      pushes: []
    },
    context
  )

  expect(notices).toMatchObject([{ kind: 'opened' }])
  expect(cards.hasMergedProducer('session-1', 'child-1')).toBe(false)
  expect(vi.mocked(getPRByNumber)).not.toHaveBeenCalled()
})
