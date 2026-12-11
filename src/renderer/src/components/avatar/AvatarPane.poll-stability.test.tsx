// @vitest-environment happy-dom

import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import { BOTS_CAPABILITY } from '../../../../shared/bots/bot-capability'
import type { BotDraft } from '../../../../shared/bots/bot-types'
import type { AvatarThreadResult } from '../../../../shared/rpc-contract/avatar-params'
import type { BotsListResult } from '../../../../shared/rpc-contract/bots-params'
import type { RuntimeRpcResponse } from '../../../../shared/runtime-rpc-envelope'
import { refreshBots } from '../bots/use-bots-state'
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
  ensureLocalRuntimeCapabilities: async () => [AVATAR_RUNTIME_CAPABILITY, BOTS_CAPABILITY],
  readLocalRuntimeCapabilitiesOrUnknown: () => [AVATAR_RUNTIME_CAPABILITY, BOTS_CAPABILITY],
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
const THREAD: AvatarThreadResult = {
  sessionId: 'avatar-session',
  tabId: 'avatar-tab',
  worktreeId: 'folder:avatar-home'
}
const DRAFT: BotDraft = {
  id: 'draft-reused',
  name: 'Fixture worker',
  instructions: 'Original synthetic draft instructions',
  channels: ['home', 'avatar'],
  schedule: null,
  template: null,
  createdAt: START + 800,
  state: 'pending'
}
const EMPTY_BOTS: BotsListResult = { bots: [], allPaused: false, drafts: [] }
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

const feedWork = vi.mocked(interleaveAvatarFeed)
const poll = () => act(() => vi.advanceTimersByTimeAsync(AVATAR_POLL_MS))

function mountFixture() {
  vi.useFakeTimers()
  const entries = Array.from({ length: 16 }, (_, i) =>
    logEntry({
      id: `log-${i}`,
      seq: i + 1,
      at: START + 250 + i * 500,
      body: { verb: 'agent.launch' }
    })
  )
  const fixture = {
    runtimeId: 'fixture-owner',
    thread: THREAD,
    readThread: async (): Promise<RuntimeRpcResponse<AvatarThreadResult>> => ({
      id: 'reply',
      ok: true,
      result: structuredClone(fixture.thread),
      _meta: { runtimeId: fixture.runtimeId }
    }),
    readList: async (): Promise<RuntimeRpcResponse<BotsListResult>> =>
      botList(EMPTY_BOTS, fixture.runtimeId)
  }
  const results: Record<string, unknown> = {
    'avatar.state': avatarState({ items: [inboxItem()] }),
    'avatar.rules': {
      rules: [avatarRule({ createdAt: START - 1, confirmedAt: START - 1 })],
      workstreamRules: []
    },
    'avatar.log': { entries }
  }
  const unexpected = vi.fn()
  const call = vi.fn(
    async ({ method }: { method: string }): Promise<RuntimeRpcResponse<unknown>> => {
      if (method === 'bots.list') {
        return fixture.readList()
      }
      if (method === 'avatar.thread') {
        return fixture.readThread()
      }
      const result = results[method]
      if (result === undefined) {
        unexpected(method)
        throw new Error(`Unexpected fixture RPC: ${method}`)
      }
      return {
        id: 'reply',
        ok: true,
        result: structuredClone(result),
        _meta: { runtimeId: fixture.runtimeId }
      }
    }
  )
  vi.stubGlobal('api', { runtime: { call } })
  render(<AvatarPane sidebarOpen />)
  return { fixture, entries, call, unexpected }
}

function botList(result: BotsListResult, runtimeId: string): RuntimeRpcResponse<BotsListResult> {
  return { id: 'reply', ok: true, result: structuredClone(result), _meta: { runtimeId } }
}

afterEach(() => {
  cleanup()
  resetAvatarDesktopStoreForTests()
  feedWork.mockClear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('does no transcript feed work on unchanged timer polls and paints one appended action', async () => {
  const { fixture, entries, call, unexpected } = mountFixture()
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

  fixture.runtimeId = 'replacement-owner'
  entries[16] = { ...appended, body: { verb: 'loops:stop' } }
  await poll()
  expect(log.isConnected).toBe(false)
  const replacement = within(screen.getByRole('log', { name: 'Chat' }))
  expect(
    replacement.getByText('Stopped loop').closest('[data-chat-row="avatar-action"]')
  ).not.toBeNull()
  expect(replacement.queryByText('Created a worktree')).toBeNull()
  expect(feedWork).toHaveBeenCalledTimes(3)
  expect(unexpected).not.toHaveBeenCalled()
})

it('keeps the pane unverified until the same owner returns the exact thread again', async () => {
  const { fixture } = mountFixture()
  const readVerifiedThread = fixture.readThread
  const status = () => screen.getByRole('status')
  const send = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
  expect(status().textContent).toBe('Waiting to verify the avatar chat.')
  expect(send().disabled).toBe(true)

  await act(refreshAvatarState)
  const oldLog = screen.getByRole('log', { name: 'Chat' })
  expect(within(oldLog).getByText('Owner turn 7')).not.toBeNull()

  fixture.readThread = async () => ({
    id: 'refused',
    ok: false,
    error: { code: 'forbidden', message: 'Thread not allowed' }
  })
  await poll()
  expect(oldLog.isConnected).toBe(false)
  expect(status().textContent).toBe('Waiting to verify the avatar chat.')
  expect(send().disabled).toBe(true)
  expect(screen.queryByText('Owner turn 7')).toBeNull()

  fixture.thread = { ...THREAD, sessionId: 'other-session' }
  fixture.readThread = readVerifiedThread
  await poll()
  expect(screen.queryByRole('log', { name: 'Chat' })).toBeNull()
  expect(send().disabled).toBe(true)

  fixture.thread = THREAD
  await poll()
  const restoredLog = screen.getByRole('log', { name: 'Chat' })
  expect(restoredLog).not.toBe(oldLog)
  expect(within(restoredLog).getByText('Owner turn 7')).not.toBeNull()
})

it('paints one pending draft, skips equal reads, and drops it when replaced by a live bot', async () => {
  const { fixture, call, unexpected } = mountFixture()
  let list: BotsListResult = { ...EMPTY_BOTS, drafts: [DRAFT] }
  fixture.readList = async () => botList(list, fixture.runtimeId)
  await act(refreshAvatarState)

  const transcript = within(screen.getByRole('log', { name: 'Chat' }))
  const card = transcript.getByTestId('bot-draft-card')
  expect(within(card).getByText(DRAFT.instructions)).not.toBeNull()
  const work = feedWork.mock.calls.length
  const listReads = call.mock.calls.filter(([request]) => request.method === 'bots.list').length

  for (let i = 0; i < 4; i++) {
    await poll()
    expect(transcript.getByTestId('bot-draft-card')).toBe(card)
  }
  expect(call.mock.calls.filter(([request]) => request.method === 'bots.list')).toHaveLength(
    listReads + 4
  )
  expect(feedWork).toHaveBeenCalledTimes(work)

  list = {
    ...EMPTY_BOTS,
    bots: [
      {
        bot: {
          id: 'live-worker',
          name: DRAFT.name,
          instructions: DRAFT.instructions,
          channels: DRAFT.channels,
          template: DRAFT.template,
          schedule: null,
          model: null,
          paused: false,
          createdAt: START + 2_000,
          updatedAt: START + 2_000,
          deletedAt: null
        },
        openItems: 0,
        needsYou: 0,
        working: false,
        newestLine: null,
        lastActiveAt: null
      }
    ]
  }
  await poll()
  expect(transcript.queryByTestId('bot-draft-card')).toBeNull()
  expect(transcript.queryByText(DRAFT.instructions)).toBeNull()
  expect(feedWork).toHaveBeenCalledTimes(work + 1)
  await poll()
  expect(feedWork).toHaveBeenCalledTimes(work + 1)
  expect(unexpected).not.toHaveBeenCalled()
})

it.each([
  ['runtime owner', 'replacement-owner', THREAD],
  ['thread tab', 'fixture-owner', { ...THREAD, tabId: 'replacement-tab' }],
  ['thread workspace', 'fixture-owner', { ...THREAD, worktreeId: 'folder:replacement' }]
] as const)('does not carry draft text across a changed %s', async (_label, runtimeId, thread) => {
  const { fixture, unexpected } = mountFixture()
  const previous = { ...EMPTY_BOTS, drafts: [DRAFT] }
  fixture.readList = async () => botList(previous, fixture.runtimeId)
  await act(refreshAvatarState)
  const oldLog = screen.getByRole('log', { name: 'Chat' })
  expect(within(oldLog).getByText(DRAFT.instructions)).not.toBeNull()

  const heldOldRead = Promise.withResolvers<RuntimeRpcResponse<BotsListResult>>()
  const oldReadStarted = Promise.withResolvers<void>()
  fixture.readList = () => {
    oldReadStarted.resolve()
    return heldOldRead.promise
  }
  await act(async () => {
    void refreshBots()
    await oldReadStarted.promise
  })

  const oldRuntimeId = fixture.runtimeId
  fixture.runtimeId = runtimeId
  fixture.thread = thread
  const heldNewRead = Promise.withResolvers<RuntimeRpcResponse<BotsListResult>>()
  const newReadStarted = Promise.withResolvers<void>()
  fixture.readList = () => {
    newReadStarted.resolve()
    return heldNewRead.promise
  }
  await act(refreshAvatarState)
  expect(oldLog.isConnected).toBe(false)
  const replacement = within(screen.getByRole('log', { name: 'Chat' }))
  expect(replacement.getByText('Owner turn 7')).not.toBeNull()
  expect(replacement.queryByTestId('bot-draft-card')).toBeNull()

  await act(async () => {
    heldOldRead.resolve(botList(previous, oldRuntimeId))
    await newReadStarted.promise
  })
  expect(replacement.queryByText(DRAFT.instructions)).toBeNull()

  if (runtimeId !== oldRuntimeId) {
    await act(async () => {
      heldNewRead.resolve(botList(previous, oldRuntimeId))
    })
    expect(replacement.queryByTestId('bot-draft-card')).toBeNull()
  }

  const instructions = 'Replacement synthetic draft instructions'
  const accepted = { ...EMPTY_BOTS, drafts: [{ ...DRAFT, instructions }] }
  if (runtimeId === oldRuntimeId) {
    await act(async () => {
      heldNewRead.resolve(botList(accepted, runtimeId))
    })
  } else {
    fixture.readList = async () => botList(accepted, runtimeId)
    await poll()
  }
  const card = replacement.getByTestId('bot-draft-card')
  expect(within(card).getByText(instructions)).not.toBeNull()
  expect(replacement.queryByText(DRAFT.instructions)).toBeNull()
  expect(unexpected).not.toHaveBeenCalled()
})
