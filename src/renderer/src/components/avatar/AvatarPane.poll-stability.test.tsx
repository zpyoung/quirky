// @vitest-environment happy-dom

import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import type { RuntimeRpcResponse } from '../../../../shared/runtime-rpc-envelope'
import { ChatView, type ChatViewController } from '../chat/ChatView'
import type { ChatSessionProps } from '../chat/session/ChatSession'
import AvatarPane from './AvatarPane'
import { avatarRule, avatarState, inboxItem, logEntry } from './avatar.test-fixture'
import { interleaveAvatarFeed } from './blocks/avatar-block-feed'
import {
  AVATAR_POLL_MS,
  refreshAvatarState,
  resetAvatarDesktopStoreForTests
} from './use-avatar-state'

vi.mock('./blocks/avatar-block-feed', { spy: true })
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: async () => [AVATAR_RUNTIME_CAPABILITY],
  readLocalRuntimeCapabilitiesOrUnknown: () => [AVATAR_RUNTIME_CAPABILITY],
  subscribeLocalRuntimeCapabilitiesKnown: () => () => undefined,
  subscribeLocalRuntimeCapabilityObservation: () => () => undefined
}))
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapability: () => false
}))
vi.mock('@/components/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => vi.fn()
}))
vi.mock('@/store', () => {
  const state = {
    activeView: 'terminal',
    activeWorktreeId: null,
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    workstreamsById: {},
    settings: null,
    rateLimits: {}
  }
  const useAppStore = (selector: (state: object) => unknown) => selector(state)
  useAppStore.getState = () => state
  return { useAppStore }
})

const START = Date.UTC(2026, 11, 10, 12)
const journalItems: AgentJournalRenderItem[] = Array.from({ length: 8 }, (_, i) => ({
  itemId: `user-${i}`,
  revision: 1,
  sequence: i + 1,
  observedAt: START + i * 1_000,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `Owner turn ${i}` }] }
}))
const controller = {
  journalItems,
  epoch: 'fixture-epoch',
  prompts: [],
  messages: [],
  optionSurface: { getSnapshot: () => [], subscribe: () => () => undefined },
  rewind: { surface: undefined },
  backgroundTasks: { children: [] },
  subagentRoster: new Map(),
  isWorking: false
}

vi.mock('../chat/session/ChatSession', () => ({
  ChatSession: ({ sessionId, target, agent, avatar }: ChatSessionProps) => (
    <ChatView
      // SAFETY: the fixture supplies the journal and fields read by this inert ChatView.
      controller={controller as unknown as ChatViewController}
      sessionId={sessionId}
      target={target}
      agent={agent}
      header={avatar?.header}
      avatarFeed={avatar?.feed}
    />
  )
}))

afterEach(() => {
  cleanup()
  resetAvatarDesktopStoreForTests()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('does no transcript feed work on unchanged timer polls and paints one appended action', async () => {
  vi.useFakeTimers()
  const entries = Array.from({ length: 16 }, (_, i) =>
    logEntry({
      id: `log-${i}`,
      seq: i + 1,
      at: START + 250 + i * 500,
      body: { verb: 'agent.launch' }
    })
  )
  const results: Record<string, unknown> = {
    'avatar.state': avatarState({ items: [inboxItem()] }),
    'avatar.rules': {
      rules: [avatarRule({ createdAt: START - 1, confirmedAt: START - 1 })],
      workstreamRules: []
    },
    'avatar.log': { entries },
    'avatar.thread': {
      sessionId: 'avatar-session',
      tabId: 'avatar-tab',
      worktreeId: 'folder:avatar-home'
    }
  }
  let runtimeId = 'fixture-owner'
  const call = vi.fn(
    async ({ method }: { method: string }): Promise<RuntimeRpcResponse<unknown>> => {
      const result = results[method]
      if (result === undefined) {
        throw new Error(`Unexpected fixture RPC: ${method}`)
      }
      return { id: 'reply', ok: true, result: structuredClone(result), _meta: { runtimeId } }
    }
  )
  vi.stubGlobal('api', { runtime: { call } })
  const feedWork = vi.mocked(interleaveAvatarFeed)
  const poll = () => act(() => vi.advanceTimersByTimeAsync(AVATAR_POLL_MS))

  render(<AvatarPane sidebarOpen />)
  await act(refreshAvatarState)
  const log = screen.getByRole('log', { name: 'Chat' })
  const transcript = within(log)
  expect(transcript.getByText('Owner turn 7')).not.toBeNull()
  expect(feedWork).toHaveBeenCalledTimes(1)

  for (let i = 0; i < 4; i++) {
    await poll()
    expect(feedWork).toHaveBeenCalledTimes(1)
  }
  expect(call.mock.calls.filter(([request]) => request.method === 'avatar.log')).toHaveLength(5)
  expect(transcript.queryByText('Created a worktree')).toBeNull()

  const appended = logEntry({
    id: 'log-new',
    seq: 17,
    at: START + 8_500,
    body: { verb: 'worktree.create' }
  })
  entries.push(appended)
  await poll()
  expect(
    transcript.getByText('Created a worktree').closest('[data-chat-row="avatar-action"]')
  ).not.toBeNull()
  expect(feedWork).toHaveBeenCalledTimes(2)

  await poll()
  expect(feedWork).toHaveBeenCalledTimes(2)

  runtimeId = 'replacement-owner'
  entries[16] = { ...appended, body: { verb: 'loops:stop' } }
  await poll()
  expect(log.isConnected).toBe(false)
  const replacement = within(screen.getByRole('log', { name: 'Chat' }))
  expect(
    replacement.getByText('Stopped loop').closest('[data-chat-row="avatar-action"]')
  ).not.toBeNull()
  expect(replacement.queryByText('Created a worktree')).toBeNull()
  expect(feedWork).toHaveBeenCalledTimes(3)
})
