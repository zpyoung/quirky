import { describe, expect, it, vi } from 'vitest'
import type { AvatarSessionState, AvatarSettings } from '../../shared/avatar/avatar-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import type { AgentSessionStatusEvent } from '../../shared/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session-turn-completion-wire'
import { formatScreenContextEnvelope } from '../../shared/avatar/avatar-envelopes'
import { AvatarDatabase } from './avatar-database'
import { AVATAR_TOOL_FULL_NAME } from './avatar-launch-binding'
import { AvatarRuntime } from './avatar-runtime'
import {
  AVATAR_RUNTIME_CALLER_KEY,
  AVATAR_WAKE_CALLER_KEY,
  type AvatarLauncher,
  type AvatarSessionHost
} from './avatar-runtime-ports'
import { createAvatarStores } from './avatar-stores'

// operation ids embed a 13-digit epoch, so the clock must look like a real one
const NOW = 1_765_000_000_000
const HOME = {
  folderWorkspaceId: 'home-1',
  workspaceKey: 'folder:home-1',
  folderPath: '/p/home'
} as const

type SentTurn = { callerKey: string; clientMessageId: string; text: string }
type ClearAnswer = { ok: true; value: object } | { ok: false; refusal: { code: string } }

function contextUsageAt(percentage: number) {
  return {
    used: {
      kind: 'report' as const,
      model: 'claude-test',
      usedTokens: percentage * 1000,
      windowTokens: 100_000,
      percentage,
      categories: [],
      capturedAt: 1
    }
  }
}

/** A structured host that records what the runtime asks of it; tests drive its feeds by hand. */
function fakeHost() {
  const journal: {
    items: AgentJournalRenderItem[]
    submissions: AgentJournalSubmission[]
    working: boolean
    percent: number
    clearAnswers: ClearAnswer[]
  } = { items: [], submissions: [], working: false, percent: 0, clearAnswers: [] }
  const sent: SentTurn[] = []
  const feeds: {
    status?: (event: AgentSessionStatusEvent) => void
    completion?: (event: AgentSessionTurnCompletionEvent) => void
  } = {}
  const host = {
    deps: { store: { getRecord: () => ({ lease: { runtimeFence: 7 } }) } },
    send: vi.fn(
      async (
        caller: { callerKey: string },
        mutation: {
          envelope: { clientOperationId: string }
          body: { blocks: { type: string; text: string }[] }
        }
      ) => {
        const clientMessageId = mutation.envelope.clientOperationId
        sent.push({
          callerKey: caller.callerKey,
          clientMessageId,
          text: mutation.body.blocks[0]!.text
        })
        return {
          ok: true,
          value: {
            clientMessageId,
            submission: { clientMessageId, dispatchState: 'accepted', providerItemId: null }
          }
        }
      }
    ),
    waitForSendSettlement: vi.fn(),
    conversationCommand: vi.fn(async () => journal.clearAnswers.shift() ?? { ok: true, value: {} }),
    subscribeStatus: (subscriber: { emit: (event: AgentSessionStatusEvent) => void }) => {
      feeds.status = subscriber.emit
      return () => {}
    },
    subscribeTurnCompletions: (subscriber: {
      emit: (event: AgentSessionTurnCompletionEvent) => void
    }) => {
      feeds.completion = subscriber.emit
      return () => {}
    },
    history: async () => ({
      ok: true,
      page: { items: journal.items, submissions: journal.submissions, queuedMessages: [] }
    }),
    isWorking: async () => journal.working,
    close: vi.fn(async () => {}),
    readOptions: vi.fn(async () => ({
      contextUsage: { current: contextUsageAt(journal.percent) }
    }))
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime calls only the members built above; the rest of the host is never read.
    host: host as unknown as AvatarSessionHost,
    raw: host,
    journal,
    sent,
    completeTurn: (sessionId: string, turnId: string) =>
      feeds.completion?.({
        type: 'completion',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime reads only the session and turn ids of a completion.
        completion: { sessionId, turnId, outcome: 'completed', completedAt: 1 } as never
      }),
    working: (sessionId: string) =>
      feeds.status?.({
        type: 'status',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime reads only the session id and status of a summary.
        session: { sessionId, status: 'working' } as never
      })
  }
}

function fakeLauncher() {
  let minted = 0
  let deathListener: ((sessionId: string) => void) | null = null
  const launcher = {
    ensureHome: vi.fn(async () => HOME),
    mintSessionId: () => `avatar-${++minted}`,
    launch: vi.fn(async (_args: { sessionId: string; prompt: string }) => ({ tabId: 'tab-1' })),
    resume: vi.fn(async (_args: { sessionId: string; providerSessionId: string }) => {}),
    providerConversationOf: vi.fn((_sessionId: string): string | null => 'provider-1'),
    sessionHealth: vi.fn((_sessionId: string): 'alive' | 'crashed' | 'missing' => 'alive'),
    onDeath: async (listener: (sessionId: string) => void) => {
      deathListener = listener
      return () => {}
    },
    worktreeIdOf: async () => 'folder:home-1'
  } satisfies AvatarLauncher
  return { launcher, die: (sessionId: string) => deathListener?.(sessionId) }
}

function setup(options: { saved?: AvatarSessionState; settings?: Partial<AvatarSettings> } = {}) {
  const now = (): number => NOW
  const stores = createAvatarStores(new AvatarDatabase(':memory:'), now)
  let saved: AvatarSessionState | null = options.saved ?? null
  const presence: boolean[] = []
  const timers: { run: () => void; delayMs: number }[] = []
  const settings: AvatarSettings = {
    enabled: true,
    engine: { agent: 'claude', model: null },
    fallback: null,
    ...options.settings
  }
  const host = fakeHost()
  const { launcher, die } = fakeLauncher()
  const runtime = new AvatarRuntime({
    settings: () => settings,
    setEnabledSetting: (enabled) => {
      settings.enabled = enabled
    },
    isDesktopHost: true,
    stores,
    stateFile: {
      load: () => saved,
      save: (state) => {
        saved = state
      }
    },
    host: async () => host.host,
    launcher,
    gate: { invoke: async () => ({ result: null }), endTurn: () => {} },
    presence: { setPresent: (present) => presence.push(present) },
    now,
    setTimer: (run, delayMs) => {
      timers.push({ run, delayMs })
      return () => {}
    },
    logger: { info: () => {}, warn: () => {} }
  })
  return {
    runtime,
    stores,
    host,
    launcher,
    die,
    presence,
    timers,
    saved: () => saved,
    logKinds: () => stores.log.list().map((entry) => entry.kind)
  }
}

/** Starts fresh and passes the init probe, so the avatar is running on `avatar-1`. */
async function running(options: Parameters<typeof setup>[0] = {}) {
  const rig = setup(options)
  await rig.runtime.start()
  rig.runtime.launchBinding().observeInit('avatar-1', [AVATAR_TOOL_FULL_NAME])
  return rig
}

function savedState(overrides: Partial<AvatarSessionState>): AvatarSessionState {
  return {
    status: 'running',
    downReason: null,
    sessionId: 'avatar-recorded',
    providerSessionId: null,
    tabId: 'tab-recorded',
    homeWorkspaceKey: HOME.workspaceKey,
    engine: 'claude',
    fallbackUntil: null,
    restarts: [],
    turnOriginsByTurnId: {},
    pendingWakes: {},
    updatedAt: 1,
    ...overrides
  }
}

describe('AvatarRuntime', () => {
  it('starts once in its home folder and runs only after the init probe passes', async () => {
    const rig = setup()
    await Promise.all([rig.runtime.start(), rig.runtime.start()])

    expect(rig.launcher.launch).toHaveBeenCalledTimes(1)
    expect(rig.launcher.launch.mock.calls[0]![0]).toMatchObject({ sessionId: 'avatar-1' })
    expect(rig.runtime.state()).toMatchObject({ status: 'starting', sessionId: 'avatar-1' })
    expect(rig.presence).not.toContain(true)

    rig.runtime.launchBinding().observeInit('avatar-1', [AVATAR_TOOL_FULL_NAME])

    expect(rig.runtime.state()).toMatchObject({ status: 'running', tabId: 'tab-1' })
    expect(rig.presence.at(-1)).toBe(true)
    expect(rig.logKinds()).toEqual(['up'])
    await rig.runtime.start()
    expect(rig.launcher.launch).toHaveBeenCalledTimes(1)
  })

  it('keeps the recorded session on host start, and resumes a crashed one into a new chat', async () => {
    const alive = setup({ saved: savedState({}) })
    await alive.runtime.start()
    expect(alive.launcher.launch).not.toHaveBeenCalled()
    expect(alive.runtime.state()).toMatchObject({ status: 'running', sessionId: 'avatar-recorded' })

    const crashed = setup({ saved: savedState({}) })
    crashed.launcher.sessionHealth.mockReturnValue('crashed')
    await crashed.runtime.start()
    expect(crashed.launcher.resume).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'avatar-1', providerSessionId: 'provider-1' })
    )
    expect(crashed.runtime.state()).toMatchObject({ status: 'running', sessionId: 'avatar-1' })
    expect(crashed.runtime.state().restarts).toHaveLength(1)
    expect(() =>
      crashed.runtime.launchBinding().profileFor({
        sessionId: 'avatar-recorded',
        location: { workspaceKind: 'folder', workspaceId: HOME.folderWorkspaceId }
      })
    ).toThrow(/only the avatar runs/)
  })

  it('starts fresh with the restart seed when the crashed session cannot be resumed', async () => {
    const rig = setup({ saved: savedState({}) })
    rig.launcher.sessionHealth.mockReturnValue('crashed')
    rig.launcher.resume.mockRejectedValueOnce(new Error('transcript gone'))
    await rig.runtime.start()

    expect(rig.launcher.launch).toHaveBeenCalledTimes(1)
    expect(rig.launcher.launch.mock.calls[0]![0].prompt).toContain(
      'You are a fresh session replacing one that stopped.'
    )
  })

  it('allows 3 restarts in 10 minutes, then goes down', async () => {
    const rig = await running()
    rig.launcher.sessionHealth.mockReturnValue('crashed')
    for (const sessionId of ['avatar-1', 'avatar-2', 'avatar-3']) {
      rig.die(sessionId)
      await vi.waitFor(() => expect(rig.runtime.state().sessionId).not.toBe(sessionId))
    }
    expect(rig.runtime.state()).toMatchObject({ status: 'running', sessionId: 'avatar-4' })

    rig.die('avatar-4')
    await vi.waitFor(() => expect(rig.runtime.state().status).toBe('down'))
    expect(rig.runtime.state().downReason).toBe('restart-budget')
    expect(rig.presence.at(-1)).toBe(false)
  })

  it('treats a probe that finds any other tool as a crash and replaces the session', async () => {
    const rig = setup()
    await rig.runtime.start()
    rig.runtime.launchBinding().observeInit('avatar-1', [AVATAR_TOOL_FULL_NAME, 'Bash'])

    await vi.waitFor(() => expect(rig.launcher.launch).toHaveBeenCalledTimes(2))
    expect(rig.host.raw.close).toHaveBeenCalledWith('avatar-1', 'evict')
    expect(rig.launcher.resume).not.toHaveBeenCalled()
    expect(rig.logKinds()).toContain('engine-rejected')
    expect(rig.runtime.state()).toMatchObject({ status: 'starting', sessionId: 'avatar-2' })
    expect(rig.runtime.state().restarts).toHaveLength(1)
  })

  it('refreshes only at a turn boundary at 80 %, seeded from rules, directives and the log (SC-12)', async () => {
    const rig = await running()
    rig.stores.rules.add(
      {
        text: 'Never merge on Fridays',
        kind: 'judgment',
        action: null,
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    rig.stores.directives.add({ text: 'Watch billing-api closely', until: null, target: null })
    rig.stores.log.append({
      kind: 'action',
      target: null,
      body: { verb: 'loops_stop', loop: 'nightly' }
    })

    rig.host.journal.percent = 79
    rig.host.completeTurn('avatar-1', 'turn-1')
    await vi.waitFor(() => expect(rig.host.raw.readOptions).toHaveBeenCalledTimes(1))
    await rig.runtime.refresh('engine-return')
    expect(rig.host.raw.conversationCommand).not.toHaveBeenCalled()
    expect(rig.host.raw.send).not.toHaveBeenCalled()

    rig.host.journal.percent = 80
    rig.host.completeTurn('avatar-1', 'turn-2')
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))

    expect(rig.host.raw.conversationCommand).toHaveBeenCalledWith(
      { callerKey: AVATAR_RUNTIME_CALLER_KEY },
      expect.objectContaining({
        command: 'clear',
        envelope: expect.objectContaining({ sessionId: 'avatar-1', expectedRuntimeFence: 7 })
      })
    )
    const seed = rig.host.sent[0]!
    expect(seed.callerKey).toBe(AVATAR_WAKE_CALLER_KEY)
    expect(seed.text).toContain('Your earlier context was cleared.')
    expect(seed.text).toContain('Never merge on Fridays')
    expect(seed.text).toContain('Watch billing-api closely')
    expect(seed.text).toContain('nightly')
    expect(rig.runtime.state().status).toBe('running')
    expect(rig.logKinds()).toContain('refreshed')
  })

  it('waits for the boundary when asked to refresh mid-turn', async () => {
    const rig = await running()
    rig.host.journal.working = true
    await rig.runtime.refresh('manual')
    expect(rig.host.raw.conversationCommand).not.toHaveBeenCalled()

    rig.host.journal.working = false
    rig.host.completeTurn('avatar-1', 'turn-1')
    await vi.waitFor(() => expect(rig.host.raw.conversationCommand).toHaveBeenCalledTimes(1))
  })

  it('retries a refused clear at the next boundary without counting a crash', async () => {
    const rig = await running()
    rig.host.journal.percent = 92
    rig.host.journal.clearAnswers.push({ ok: false, refusal: { code: 'promptPending' } })

    rig.host.completeTurn('avatar-1', 'turn-1')
    await vi.waitFor(() => expect(rig.host.raw.conversationCommand).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(rig.runtime.state().status).toBe('running'))
    expect(rig.host.sent).toHaveLength(0)
    expect(rig.runtime.state().restarts).toEqual([])

    rig.host.completeTurn('avatar-1', 'turn-2')
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
    expect(rig.host.raw.conversationCommand).toHaveBeenCalledTimes(2)
  })

  it('goes down for usage until the limit resets, releasing presence so items go to you directly (SC-13b)', async () => {
    const rig = await running()
    rig.host.journal.items = [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage check reads only a row's sequence and status failure.
      {
        itemId: 'status-1',
        sequence: 5,
        body: {
          kind: 'status',
          text: 'Usage limit reached',
          failure: { kind: 'usageLimitReached', usageLimit: { resetsAt: NOW + 3_600_000 } }
        }
      } as unknown as AgentJournalRenderItem
    ]
    rig.host.completeTurn('avatar-1', 'turn-1')

    await vi.waitFor(() => expect(rig.runtime.state().downReason).toBe('usage'))
    expect(rig.presence.at(-1)).toBe(false)
    expect(rig.host.raw.close).toHaveBeenCalledWith('avatar-1', 'evict')
    expect(rig.timers.at(-1)?.delayMs).toBe(3_600_000)
    expect(rig.runtime.currentSessionId()).toBeNull()

    rig.timers.at(-1)!.run()
    await vi.waitFor(() => expect(rig.runtime.state().status).toBe('running'))
    expect(rig.presence.at(-1)).toBe(true)
  })

  it('stays down with no eligible engine and never launches, so everything is delivered directly (SC-13b)', async () => {
    const rig = setup({ settings: { engine: { agent: 'codex', model: null } } })
    await rig.runtime.start()

    expect(rig.runtime.state()).toMatchObject({ status: 'down', downReason: 'no-eligible-engine' })
    expect(rig.launcher.launch).not.toHaveBeenCalled()
    expect(rig.presence).toEqual([false])
  })

  it('marks a turn inbox only when a pending wake opened it, so a queued message of yours stays a user turn', async () => {
    const rig = await running()
    // the launch's own seed turn reads as host-started
    rig.host.journal.items = [runningTurn('turn-seed', 'seed-row', 1)]
    rig.host.working('avatar-1')
    await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-seed'))
    expect(rig.runtime.currentTurn()?.origin).toBe('inbox')
    rig.host.journal.items = []
    rig.host.completeTurn('avatar-1', 'turn-seed')

    rig.runtime.wake({ batchId: 'batch-1', items: [], userActions: [], openedAt: 1 })
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
    const wake = rig.host.sent[0]!
    expect(wake.callerKey).toBe(AVATAR_WAKE_CALLER_KEY)
    expect(wake.text).toContain('<inbox-batch id="batch-1">')
    expect(rig.runtime.state().pendingWakes).toEqual({ [wake.clientMessageId]: 'batch-1' })

    rig.host.journal.items = [
      runningTurn('turn-wake', agentJournalSubmissionKey(wake.clientMessageId), 2)
    ]
    rig.host.working('avatar-1')
    await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-wake'))
    expect(rig.runtime.currentTurn()).toMatchObject({ origin: 'inbox', batchId: 'batch-1' })
    expect(rig.runtime.state().pendingWakes).toEqual({})
    rig.host.completeTurn('avatar-1', 'turn-wake')
    expect(rig.runtime.currentTurn()).toBeNull()

    const screen = {
      windowId: 'w1',
      label: 'billing-api',
      view: 'worktree',
      worktreeId: 'wt-1',
      hostId: null,
      tab: null,
      file: null
    }
    rig.host.journal.items = [
      runningTurn('turn-user', 'user-row', 3),
      userRow('user-row', 4, `${formatScreenContextEnvelope(screen)}fix the flaky test`)
    ]
    rig.host.working('avatar-1')
    await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-user'))
    expect(rig.runtime.currentTurn()).toMatchObject({
      origin: 'user',
      batchId: null,
      userText: 'fix the flaky test',
      screenContext: screen
    })
  })
})

function runningTurn(turnId: string, userItemId: string, sequence: number): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: turn reading uses only the item's sequence, root-ness and turn body.
  return {
    itemId: `turn:${turnId}`,
    revision: 1,
    sequence,
    observedAt: 1,
    body: { kind: 'turn', turnId, state: 'running', userItemId }
  } as AgentJournalRenderItem
}

function userRow(itemId: string, sequence: number, text: string): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a user row is read for its id, role and text blocks only.
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 1,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  } as AgentJournalRenderItem
}
