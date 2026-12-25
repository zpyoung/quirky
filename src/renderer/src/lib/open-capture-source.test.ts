// @vitest-environment happy-dom

import { toast } from 'sonner'
import { beforeEach, expect, it, vi } from 'vitest'
import { readChatReadingPosition } from '@/components/native-chat/native-chat-reading-position-store'
import { useAppStore } from '@/store'
import type { Tab } from '../../../shared/tab-types'
import { openCaptureSource } from './open-capture-source'
import { activateAndRevealWorkspace } from './worktree-activation'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('./worktree-activation', () => ({ activateAndRevealWorkspace: vi.fn(() => ({})) }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: vi.fn(async () => ({})) }))

const WORKSPACE = 'repo1::/repo1'
const tab: Tab = {
  id: 'tab-1',
  worktreeId: WORKSPACE,
  groupId: 'group-1',
  contentType: 'agent-session',
  entityId: 'chat-1',
  executionHostId: 'local',
  label: 'Rate limits',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}
const answer = {
  kind: 'chat',
  sessionId: 'chat-1',
  part: { kind: 'message', id: 'answer-1' },
  workspaceId: `worktree:${WORKSPACE}`
} as const

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ ...useAppStore.getInitialState() })
})

it('opens the chat a saved answer came from, at that answer', () => {
  useAppStore.setState({ unifiedTabsByWorktree: { [WORKSPACE]: [tab] } })
  openCaptureSource(answer)
  expect(activateAndRevealWorkspace).toHaveBeenCalledWith(
    WORKSPACE,
    expect.objectContaining({ executionHostId: 'local' })
  )
  expect(readChatReadingPosition('chat-1')).toEqual({
    atBottom: false,
    anchorItemId: 'answer-1',
    offsetPx: 0
  })
  expect(toast.error).not.toHaveBeenCalled()
})

it('says so when the chat has no tab, or the plugin that holds a record is off', () => {
  openCaptureSource({ ...answer, sessionId: 'chat-2' })
  expect(readChatReadingPosition('chat-2')).toBeNull()
  openCaptureSource({
    kind: 'record',
    pluginKey: 'lab.tracker',
    type: 'issue',
    id: 'QRK-1',
    projectKey: 'project:service'
  })
  expect(vi.mocked(toast.error).mock.calls).toEqual([
    [expect.stringContaining('chat')],
    [expect.stringContaining('plugin')]
  ])
})
