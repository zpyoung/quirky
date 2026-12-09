import { afterEach, expect, it, vi } from 'vitest'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { ChatReviewNotice } from '../../../shared/native-chat-review'
import { getPRForBranch } from '../../github/client'
import { getPRChecksViaRestFallback } from '../../github/client/check/get-pr-checks'
import { ChatReviewCards } from './chat-review-cards'

vi.mock('../../github/client', () => ({ getPRForBranch: vi.fn() }))
vi.mock('../../github/client/check/get-pr-checks', () => ({ getPRChecksViaRestFallback: vi.fn() }))
vi.mock('../../github/github-api-repository', () => ({
  resolveGitHubRepoExecution: async () => ({ ownerRepo: FORGE, ghOptions: {} })
}))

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

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.resetAllMocks()
})

function recorded() {
  const notices: ChatReviewNotice[] = []
  return {
    notices,
    context: {
      sessionId: 'session-1',
      directory: '/workspace',
      current: () => true,
      publish: async (_key: string, notice: ChatReviewNotice) => {
        notices.push(notice)
      }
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
