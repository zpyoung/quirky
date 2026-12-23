import { beforeEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  revert: vi.fn(),
  assertAuthority: vi.fn(),
  refreshMergedPullRequest: vi.fn(),
  rpc: vi.fn()
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ recordFeatureInteraction: vi.fn() }) }
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('@/runtime/merge-head-fence-warning', () => ({
  mergeHeadFenceWarning: async () => null,
  withMergeHeadFenceWarning: (description: string) => description
}))
vi.mock('./refresh-merged-pull-request', () => ({
  refreshMergedPullRequest: mocks.refreshMergedPullRequest
}))
vi.mock('@/components/github/github-work-item-comment-mutations', () => ({}))
vi.mock('@/components/github/github-work-item-edit-mutations', () => ({
  runPullRequestStateUpdate: mocks.update
}))
vi.mock('@/components/task-page-github-dialog-state-authority', () => ({
  assertTaskPageGitHubDialogStateAuthority: mocks.assertAuthority
}))

import { changePullRequestState, mergePullRequest } from './merge-actions'

const item: GitHubWorkItem = {
  id: 'pr:7',
  repoId: 'repo-1',
  type: 'pr',
  number: 7,
  title: 'PR',
  state: 'open',
  url: 'https://github.com/acme/widgets/pull/7',
  labels: [],
  updatedAt: '',
  author: null
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.assertAuthority.mockReset().mockReturnValue({ revert: mocks.revert })
  mocks.refreshMergedPullRequest.mockReset().mockResolvedValue(undefined)
})

it.each([
  { confirmed: true, ok: true, states: ['merged'] },
  { confirmed: true, ok: false, states: [] },
  { confirmed: false, ok: true, states: [] }
])(
  'refreshes shared PR facts only after a confirmed successful merge ($confirmed/$ok)',
  async ({ confirmed, ok, states }) => {
    mocks.rpc.mockResolvedValue({ ok, error: 'Merge rejected' })
    const applied: string[] = []
    const args = {
      mergeDisabled: false,
      method: 'squash' as const,
      item,
      expectedHeadSha: 'head-sha',
      repoPath: '/repo',
      repoId: item.repoId,
      prRepo: null,
      mergeTarget: { kind: 'local' } as const,
      confirm: async () => confirmed,
      setMergePending: vi.fn(),
      applyStatePatch: (state: GitHubWorkItem['state']) => {
        applied.push(state)
      },
      onMutated: vi.fn()
    }
    await mergePullRequest(args)
    expect(applied).toEqual(states)
    if (confirmed && ok) {
      expect(mocks.refreshMergedPullRequest).toHaveBeenCalledWith(expect.anything(), args)
    } else {
      expect(mocks.refreshMergedPullRequest).not.toHaveBeenCalled()
    }
  }
)

it('keeps the successful merge visible when refreshing shared facts fails', async () => {
  mocks.rpc.mockResolvedValue({ ok: true })
  mocks.refreshMergedPullRequest.mockRejectedValue(new Error('Host disconnected'))
  const applied = vi.fn()
  const onMutated = vi.fn()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    await mergePullRequest({
      mergeDisabled: false,
      method: 'squash',
      item,
      expectedHeadSha: 'head-sha',
      repoPath: '/repo',
      repoId: item.repoId,
      prRepo: null,
      mergeTarget: { kind: 'local' },
      confirm: async () => true,
      setMergePending: vi.fn(),
      applyStatePatch: applied,
      onMutated
    })
    expect(applied).toHaveBeenCalledExactlyOnceWith('merged')
    expect(onMutated).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledOnce()
  } finally {
    warn.mockRestore()
  }
})

it.each([
  { ownsState: true, states: ['closed', 'open'] },
  { ownsState: false, states: ['closed'] }
])(
  'rolls a failed close back only while it owns the row (owns=$ownsState)',
  async ({ ownsState, states }) => {
    mocks.update.mockRejectedValue(new Error('rejected'))
    mocks.revert.mockReturnValue(ownsState)
    const applied: string[] = []
    await changePullRequestState({
      canMutateState: true,
      statePending: false,
      nextState: 'closed',
      localState: 'open',
      item,
      repoPath: '/repo',
      repoId: 'repo-1',
      projectOrigin: undefined,
      prRepo: null,
      confirm: async () => true,
      setStatePending: vi.fn(),
      applyStatePatch: (state) => applied.push(state),
      onMutated: vi.fn()
    })
    expect(applied).toEqual(states)
    expect(mocks.assertAuthority).toHaveBeenCalledWith(
      expect.objectContaining({ repoId: 'repo-1', itemId: 'pr:7', state: 'closed' })
    )
  }
)
