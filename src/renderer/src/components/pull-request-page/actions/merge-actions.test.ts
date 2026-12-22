import { beforeEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'

const mocks = vi.hoisted(() => ({ update: vi.fn(), revert: vi.fn(), assertAuthority: vi.fn() }))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ recordFeatureInteraction: vi.fn() }) }
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/merge-head-fence-warning', () => ({}))
vi.mock('@/components/github/github-work-item-comment-mutations', () => ({}))
vi.mock('@/components/github/github-work-item-edit-mutations', () => ({
  runPullRequestStateUpdate: mocks.update
}))
vi.mock('@/components/task-page-github-dialog-state-authority', () => ({
  assertTaskPageGitHubDialogStateAuthority: mocks.assertAuthority
}))

import { changePullRequestState } from './merge-actions'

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
  mocks.assertAuthority.mockReset().mockReturnValue({ revert: mocks.revert })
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
