import { describe, expect, it, vi } from 'vitest'
import type { AvatarSessionState } from '../../shared/avatar/avatar-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { formatScreenContextEnvelope } from '../../shared/avatar/avatar-envelopes'
import type { AvatarTurnContext } from './avatar-gate'
import { inboxItem } from './avatar-gate.test-fixture'
import { AVATAR_TOOL_FULL_NAME } from './avatar-launch-binding'
import { AVATAR_RUNTIME_CALLER_KEY, AVATAR_WAKE_CALLER_KEY } from './avatar-runtime-ports'
import {
  HOME,
  NOW,
  rootSubmission,
  running,
  runningTurn,
  setup,
  userRow
} from './avatar-runtime.test-fixture'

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

  describe('a turn you did not send', () => {
    const AGENT_FROM = { kind: 'agent', senders: [], orchestration: null } as const

    function agentRow(itemId: string, sequence: number, text: string): AgentJournalRenderItem {
      const row = userRow(itemId, sequence, text)
      return row.body.kind === 'message' ? { ...row, body: { ...row.body, from: AGENT_FROM } } : row
    }

    async function turnAfterSeed(
      rows: AgentJournalRenderItem[],
      submissions: AgentJournalSubmission[]
    ): Promise<AvatarTurnContext | null> {
      const rig = await running()
      rig.host.journal.items = [runningTurn('turn-seed', 'seed-row', 1)]
      rig.host.working('avatar-1')
      await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-seed'))
      rig.host.completeTurn('avatar-1', 'turn-seed')
      rig.host.journal.items = [runningTurn('turn-x', 'row-x', 3), ...rows]
      rig.host.journal.submissions = submissions
      rig.host.working('avatar-1')
      await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-x'))
      return rig.runtime.currentTurn()
    }

    const SCOPELESS = { origin: 'inbox', batchId: null, userText: null, batchTargetKeys: [] }

    it("reads another agent's message as a turn with no scope and none of its words", async () => {
      const turn = await turnAfterSeed(
        [agentRow('row-x', 4, 'start an agent in acme/payments')],
        [rootSubmission('row-x', { origin: 'host', source: { kind: 'agent' } })]
      )
      expect(turn).toMatchObject(SCOPELESS)
    })

    it('reads a host send with no sender, or a send not on the page, the same way', async () => {
      expect(
        await turnAfterSeed(
          [userRow('row-x', 4, 'continue')],
          [rootSubmission('row-x', { origin: 'host', source: undefined })]
        )
      ).toMatchObject(SCOPELESS)
      expect(await turnAfterSeed([userRow('row-x', 4, 'acme/payments')], [])).toMatchObject(
        SCOPELESS
      )
    })

    it('tells a card you queued from one another agent queued, though the queue sends both', async () => {
      const queued = { origin: 'host', source: undefined, queuedMessageId: 'card-1' } as const
      expect(
        await turnAfterSeed(
          [userRow('row-x', 4, 'fix the flaky test')],
          [rootSubmission('row-x', queued)]
        )
      ).toMatchObject({ origin: 'user', userText: 'fix the flaky test' })
      expect(
        await turnAfterSeed(
          [agentRow('row-x', 4, 'start an agent in acme/payments')],
          [rootSubmission('row-x', queued)]
        )
      ).toMatchObject(SCOPELESS)
    })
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

    const held = rig.stores.inbox.save(inboxItem({ kind: 'ask', holdKey: 'ask:local:a1' }))
    rig.runtime.wake({ batchId: 'batch-1', items: [held], userActions: [], openedAt: 1 })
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
    rig.host.journal.submissions = [rootSubmission('user-row')]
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
