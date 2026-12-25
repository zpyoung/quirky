// @vitest-environment happy-dom

import { toast } from 'sonner'
import { beforeEach, expect, it, vi } from 'vitest'
import { goToNeedsYouSource } from '@/components/needs-you/needs-you-navigation'
import { useAppStore } from '@/store'
import { needsYouItemView } from '../../../shared/needs-you/needs-you-types'
import { openProjectActivity } from './open-project-activity'
import { activateAndRevealWorkspace } from './worktree-activation'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('./worktree-activation', () => ({ activateAndRevealWorkspace: vi.fn(() => ({})) }))
vi.mock('@/components/needs-you/needs-you-navigation', () => ({
  goToNeedsYouSource: vi.fn(() => true)
}))

const question = needsYouItemView({
  id: 'ask-1',
  kind: 'chat-prompt',
  source: { kind: 'chat-question', id: 'session-1' },
  originalText: 'Which one?',
  floor: null,
  blocked: true,
  informational: false,
  holdKey: 'chat-prompt:session-1:question-1',
  directNotice: null,
  hostId: 'local',
  remoteItemId: null,
  summary: null,
  deadlineAt: 0,
  state: 'direct',
  batchId: null,
  settledBy: null,
  createdAt: 1000,
  updatedAt: 1000
})

function waitingOn(hostKey: 'local' | `runtime:${string}`) {
  useAppStore.setState({
    needsYouHosts: {
      [hostKey]: {
        hostKey,
        environmentId: hostKey === 'local' ? null : 'build-box',
        label: hostKey,
        mode: 'ledger',
        items: [question],
        waitingWorktreeIds: new Set(),
        endedRevision: 0
      }
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ ...useAppStore.getInitialState() })
})

it('sends a decision to the surface that asked it, once', () => {
  waitingOn('local')
  openProjectActivity({ kind: 'decision', itemId: 'ask-1' })
  expect(vi.mocked(goToNeedsYouSource).mock.calls).toEqual([
    [expect.objectContaining({ item: question })]
  ])
  expect(toast.error).not.toHaveBeenCalled()
})

it('shows Needs you when nothing but its list can answer the decision', () => {
  waitingOn('local')
  vi.mocked(goToNeedsYouSource).mockReturnValueOnce(false)
  openProjectActivity({ kind: 'decision', itemId: 'ask-1' })
  expect(useAppStore.getState()).toMatchObject({
    rightSidebarOpen: true,
    rightSidebarTab: 'needs-you'
  })
  expect(toast.error).not.toHaveBeenCalled()
})

it('says so when the decision is gone, and never opens the same ID of another host', () => {
  waitingOn('runtime:build-box')
  openProjectActivity({ kind: 'decision', itemId: 'ask-1' })
  expect(goToNeedsYouSource).not.toHaveBeenCalled()
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('decision'))
})

it('shows the workspace of a session that has no tab, and says when that is gone', () => {
  const session = {
    kind: 'session',
    workspaceId: 'repo1::/repo1',
    surface: { kind: 'chat', sessionId: 'chat-1' }
  } as const
  openProjectActivity(session)
  expect(activateAndRevealWorkspace).toHaveBeenCalledWith('repo1::/repo1', {
    executionHostId: 'local'
  })
  expect(toast.error).not.toHaveBeenCalled()

  vi.mocked(activateAndRevealWorkspace).mockReturnValue(false)
  openProjectActivity(session)
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('session'))
})
