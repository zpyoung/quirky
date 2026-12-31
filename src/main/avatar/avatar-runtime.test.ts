import { describe, expect, it, vi } from 'vitest'
import type { AvatarSessionState, InboxItemKind } from '../../shared/avatar/avatar-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { formatScreenContextEnvelope } from '../../shared/avatar/avatar-envelopes'
import type { AvatarTurnContext } from './avatar-gate'
import { inboxItem } from './avatar-gate.test-fixture'
import { AvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { AvatarPresence } from './avatar-presence'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { AVATAR_TOOL_FULL_NAME } from './avatar-launch-binding'
import { AVATAR_RUNTIME_CALLER_KEY, AVATAR_WAKE_CALLER_KEY } from './avatar-runtime-ports'
import {
  HOME,
  NOW,
  rootSubmission,
  running,
  runningTurn,
  setup,
  standingRule,
  userRow
} from './avatar-runtime.test-fixture'

/** The journal's status row when the engine hits its usage limit, resetting in an hour. */
function usageLimitRow(): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage check reads only a row's sequence and status failure.
  return {
    itemId: 'status-1',
    sequence: 5,
    body: {
      kind: 'status',
      text: 'Usage limit reached',
      failure: { kind: 'usageLimitReached', usageLimit: { resetsAt: NOW + 3_600_000 } }
    }
  } as unknown as AgentJournalRenderItem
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

  it('owns the chat a resume is opening before it becomes current, and never the one it replaced', async () => {
    const rig = setup({ saved: savedState({}) })
    rig.launcher.sessionHealth.mockReturnValue('crashed')
    const duringResume: { opening: boolean; alreadyCurrent: boolean }[] = []
    rig.launcher.resume.mockImplementationOnce(async ({ sessionId }) => {
      // a Mercury chat binds its tools here, while it opens
      duringResume.push({
        opening: rig.runtime.isLiveSession(sessionId),
        alreadyCurrent: rig.runtime.currentSessionId() === sessionId
      })
    })
    await rig.runtime.start()
    expect(duringResume).toEqual([{ opening: true, alreadyCurrent: false }])
    expect(rig.runtime.isLiveSession('avatar-1')).toBe(true)
    expect(rig.runtime.isLiveSession('avatar-recorded')).toBe(false)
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

  it('keeps a failed refresh seed owed without leaving the session refreshing', async () => {
    const rig = await running()
    rig.host.raw.send.mockRejectedValueOnce(new Error('seed send disconnected'))

    await expect(rig.runtime.refresh('manual')).resolves.toBeUndefined()
    expect(rig.runtime.state().status).toBe('running')
    expect(rig.host.sent).toEqual([])
    expect(rig.runtime.state().pendingWakes).toEqual({})

    rig.host.completeTurn('avatar-1', 'next-boundary')
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
    expect(rig.host.sent[0]!.text).toContain('Your earlier context was cleared.')
    expect(rig.host.raw.conversationCommand).toHaveBeenCalledTimes(1)
    expect(rig.runtime.state().status).toBe('running')
    rig.runtime.dispose()
  })

  it('seeds a refresh that says nothing is waiting, and keeps a timed directive only until it lapses (SC-12)', async () => {
    let clock = NOW
    const rig = await running({ now: () => clock })
    const tomorrow = NOW + 24 * 3_600_000
    rig.stores.directives.add({
      text: 'Pause billing-api until tomorrow',
      until: tomorrow,
      target: null
    })

    await rig.runtime.refresh('manual')
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
    clock = tomorrow + 1
    await rig.runtime.refresh('manual')
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(2))

    const [beforeUntil, afterUntil] = rig.host.sent.map((turn) => turn.text)
    expect(beforeUntil).toContain('Waiting on you or the user:\n- none')
    expect(beforeUntil).toContain(
      `[until ${new Date(tomorrow).toISOString()}; target none] "Pause billing-api until tomorrow"`
    )
    expect(afterUntil).not.toContain('Pause billing-api')
    expect(afterUntil).toContain('Directives:\n- none')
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
    rig.host.journal.items = [usageLimitRow()]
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

  it('goes down for usage and delivers every held item to you directly (SC-13b)', async () => {
    const delivered: { itemId: string; reason: string }[] = []
    let hold: AvatarHold | null = null
    const rig = await running({
      presence: (stores) => {
        const own = new AvatarHold({
          hostId: AVATAR_LOCAL_HOST_ID,
          persistence: createInboxStoreHoldPersistence(stores.inbox),
          deliver: async (item, reason) => {
            delivered.push({ itemId: item.id, reason })
            return true
          },
          hasReceipt: () => false,
          now: () => NOW,
          setTimer: () => () => {}
        })
        hold = own
        return new AvatarPresence({
          localHold: () => own,
          remote: { setPresent: () => {} },
          // as startup's release: going down ends this host's lease at once
          release: { setPresent: (present) => (present ? undefined : own.setPresence(null)) },
          avatarHostId: () => 'desktop',
          now: () => NOW,
          setTimer: () => () => {}
        })
      }
    })
    const offered = (kind: InboxItemKind, holdKey: string) => ({
      kind,
      source: { kind, id: holdKey },
      originalText: holdKey,
      floor: null,
      blocked: false,
      informational: false,
      holdKey,
      directNotice: { channel: 'native' as const, request: null }
    })
    expect(hold!.offer(offered('loop-paused', 'loop:nightly:paused'))).toBe('held')
    expect(hold!.offer(offered('heimdall-escalation', 'heimdall:w1:e1'))).toBe('held')

    rig.host.journal.items = [usageLimitRow()]
    rig.host.completeTurn('avatar-1', 'turn-1')

    await vi.waitFor(() => expect(rig.runtime.state().downReason).toBe('usage'))
    await vi.waitFor(() => expect(delivered).toHaveLength(2))
    expect(delivered.every((entry) => entry.reason === 'lease-end')).toBe(true)
    expect(hold!.heldCount()).toBe(0)
    expect(rig.stores.inbox.listByState(['delivered-direct']).map((item) => item.holdKey)).toEqual([
      'loop:nightly:paused',
      'heimdall:w1:e1'
    ])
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

  describe('rules', () => {
    function heldAsk(rig: Awaited<ReturnType<typeof running>>, id: string) {
      return rig.stores.inbox.save(inboxItem({ id, kind: 'ask', holdKey: `ask:local:${id}` }))
    }

    it('seeds a fresh session with workstream standing rules and marks proposals as not in force', async () => {
      const rig = setup()
      rig.workstreams.set('ws-avatar', [
        standingRule('rule_attach', 'Approve every worktree attachment'),
        standingRule('rule_vitest', 'Workers may run local vitest one file at a time')
      ])
      rig.stores.rules.add(
        {
          text: 'Raise loop caps by 5',
          kind: 'judgment',
          action: null,
          scope: { kind: 'global', id: null },
          coversKinds: ['loop-cap']
        },
        'avatar'
      )

      await rig.runtime.start()

      const seed = rig.launcher.launch.mock.calls[0]![0].prompt
      const rules = seed.slice(seed.indexOf('Rules:'), seed.indexOf('Directives:'))
      expect(rules).not.toContain('Rules:\n- none')
      expect(rules).toContain(
        '- rule_attach [workstream ws-avatar; workstream standing rule; its liaison follows it; shown to you] "Approve every worktree attachment"'
      )
      expect(rules).toContain('rule_vitest')
      const proposals = rules.slice(rules.indexOf('Proposed rules (NOT in force'))
      expect(proposals).toContain('"Raise loop caps by 5"')
      expect(rules.slice(0, rules.indexOf('Proposed rules'))).not.toContain('Raise loop caps')
    })

    it('leads the next wake with the current rules after they change, and only then', async () => {
      const rig = await running()
      rig.runtime.wake({
        batchId: 'batch-1',
        items: [heldAsk(rig, 'a1')],
        userActions: [],
        openedAt: 1
      })
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
      expect(rig.host.sent[0]!.text).not.toContain('your rules changed')
      rig.host.completeTurn('avatar-1', 'turn-1')

      rig.workstreams.set('ws-1', [
        standingRule('rule_pr', 'Check with the user before opening a PR')
      ])
      rig.runtime.wake({
        batchId: 'batch-2',
        items: [heldAsk(rig, 'a2')],
        userActions: [],
        openedAt: 2
      })
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(2))
      const changed = rig.host.sent[1]!.text
      expect(changed.startsWith('Quirky: your rules changed.')).toBe(true)
      expect(changed).toContain('"Check with the user before opening a PR"')
      expect(changed).toContain('<inbox-batch id="batch-2">')
      rig.host.completeTurn('avatar-1', 'turn-2')

      rig.runtime.wake({
        batchId: 'batch-3',
        items: [heldAsk(rig, 'a3')],
        userActions: [],
        openedAt: 3
      })
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(3))
      expect(rig.host.sent[2]!.text).not.toContain('your rules changed')
      rig.host.completeTurn('avatar-1', 'turn-3')

      rig.workstreams.set('ws-1', [
        {
          ...standingRule('rule_pr', 'Check with the user before opening a PR'),
          removedAt: '2026-12-07T00:00:00.000Z'
        }
      ])
      rig.runtime.wake({
        batchId: 'batch-4',
        items: [heldAsk(rig, 'a4')],
        userActions: [],
        openedAt: 4
      })
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(4))
      expect(rig.host.sent[3]!.text).toContain('Quirky: your rules changed.')
      expect(rig.host.sent[3]!.text).toContain('Rules:\n- none')
    })

    it('steers a rules change into your next turn, once', async () => {
      const rig = await running()
      rig.host.journal.items = [runningTurn('turn-seed', 'seed-row', 0)]
      rig.host.working('avatar-1')
      await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-seed'))
      rig.host.completeTurn('avatar-1', 'turn-seed')
      rig.stores.rules.add(
        {
          text: 'Never merge on Fridays',
          kind: 'judgment',
          action: null,
          scope: { kind: 'global', id: null }
        },
        'user'
      )
      rig.host.journal.working = true
      rig.host.journal.items = [
        runningTurn('turn-user', 'user-row', 1),
        userRow('user-row', 2, 'status?')
      ]
      rig.host.journal.submissions = [rootSubmission('user-row')]
      rig.host.working('avatar-1')

      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
      expect(rig.runtime.currentTurn()?.origin).toBe('user')
      const steer = rig.host.sent[0]!
      expect(steer.callerKey).toBe(AVATAR_WAKE_CALLER_KEY)
      expect(steer.text).toContain('Quirky: your rules changed.')
      expect(steer.text).toContain('"Never merge on Fridays"')

      rig.host.completeTurn('avatar-1', 'turn-user')
      rig.host.journal.items = [
        runningTurn('turn-user-2', 'user-row-2', 3),
        userRow('user-row-2', 4, 'and now?')
      ]
      rig.host.journal.submissions = [rootSubmission('user-row-2')]
      rig.host.working('avatar-1')
      await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-user-2'))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(rig.host.sent).toHaveLength(1)
    })

    it('counts the rules a refresh seed shows as seen, across a reload of the saved state', async () => {
      const rig = await running()
      rig.workstreams.set('ws-1', [
        standingRule('rule_pr', 'Check with the user before opening a PR')
      ])
      await rig.runtime.refresh('manual')
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
      expect(rig.host.sent[0]!.text).toContain('"Check with the user before opening a PR"')
      expect(rig.saved()?.rulesRevision).toEqual(expect.any(String))

      rig.runtime.wake({
        batchId: 'batch-1',
        items: [heldAsk(rig, 'a1')],
        userActions: [],
        openedAt: 1
      })
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(2))
      expect(rig.host.sent[1]!.text).not.toContain('your rules changed')
    })
  })

  describe('Mercury connection switching and delayed-wake protection', () => {
    const mercuryPort = (options: { unattendedReady?: boolean } = {}) => ({
      engine: () => 'mercury' as const,
      blocked: () => null,
      unattendedReady: () => options.unattendedReady ?? true
    })

    it('refuses to switch while busy with a running turn or pending wake without calling write', async () => {
      const rig = setup({ mercury: mercuryPort() })
      await rig.runtime.start()
      expect(rig.runtime.state()).toMatchObject({
        status: 'running',
        sessionId: 'avatar-1',
        engine: 'mercury-supervisor'
      })

      rig.host.journal.working = true
      const write = vi.fn(async () => {})
      expect(await rig.runtime.switchMercuryConnection(false, write)).toBe(false)
      expect(write).not.toHaveBeenCalled()
      expect(rig.runtime.state().sessionId).toBe('avatar-1')
      expect(rig.runtime.isLiveSession('avatar-1')).toBe(true)

      rig.host.journal.working = false
      const held = rig.stores.inbox.save(inboxItem({ kind: 'ask', holdKey: 'ask:local:b1' }))
      rig.runtime.wake({ batchId: 'batch-1', items: [held], userActions: [], openedAt: 1 })
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
      expect(await rig.runtime.switchMercuryConnection(false, write)).toBe(false)
      expect(write).not.toHaveBeenCalled()
    })

    it('leaves the prior session resumable when write rejects', async () => {
      const rig = setup({ mercury: mercuryPort() })
      await rig.runtime.start()
      rig.host.journal.queued = [{ messageId: 'card-1', state: 'waiting' }]

      await expect(
        rig.runtime.switchMercuryConnection(false, async () => {
          expect(rig.runtime.isLiveSession('avatar-1')).toBe(false)
          throw new Error('commit failed')
        })
      ).rejects.toThrow('commit failed')

      expect(rig.runtime.state()).toMatchObject({
        status: 'running',
        sessionId: 'avatar-1',
        engine: 'mercury-supervisor'
      })
      expect(rig.runtime.isLiveSession('avatar-1')).toBe(true)
      expect(rig.host.journal.queued).toMatchObject([{ messageId: 'card-1', state: 'returned' }])
    })

    it('starts fresh by default while retiring the old session and holding unsent cards as returned', async () => {
      const rig = setup({ mercury: mercuryPort() })
      await rig.runtime.start()
      rig.host.journal.queued = [{ messageId: 'card-1', state: 'waiting' }]

      let writeCalls = 0
      const switched = await rig.runtime.switchMercuryConnection(false, async () => {
        writeCalls += 1
      })

      expect(switched).toBe(true)
      expect(writeCalls).toBe(1)
      expect(rig.runtime.state()).toMatchObject({
        status: 'running',
        sessionId: 'avatar-2',
        engine: 'mercury-supervisor'
      })
      expect(rig.runtime.isLiveSession('avatar-1')).toBe(false)
      expect(rig.runtime.isAvatarSession('avatar-1')).toBe(true)
      expect(rig.launcher.launch).toHaveBeenCalledTimes(2)
      expect(rig.launcher.launch.mock.calls[1]![0]).toMatchObject({
        sessionId: 'avatar-2',
        origin: { kind: 'owner' }
      })
      expect(rig.host.journal.queued).toEqual([
        {
          messageId: 'card-1',
          state: 'returned',
          returnedReason: 'Mercury connection changed. Review before sending.'
        }
      ])
    })

    it('keeps the existing session for native resume when shareHistory is true and blocks delayed wakes during switch', async () => {
      let unattended = true
      const rig = setup({
        mercury: {
          engine: () => 'mercury',
          blocked: () => null,
          unattendedReady: () => unattended
        }
      })
      await rig.runtime.start()
      rig.host.journal.queued = [{ messageId: 'card-1', state: 'waiting' }]

      const held = rig.stores.inbox.save(inboxItem({ kind: 'ask', holdKey: 'ask:local:w1' }))
      let wakeDuringSwitch = true
      const switched = await rig.runtime.switchMercuryConnection(true, async () => {
        wakeDuringSwitch = rig.runtime.wake({
          batchId: 'batch-during',
          items: [held],
          userActions: [],
          openedAt: 1
        })
        unattended = false
      })

      expect(switched).toBe(true)
      expect(wakeDuringSwitch).toBe(false)
      expect(rig.runtime.state()).toMatchObject({
        status: 'running',
        sessionId: 'avatar-1',
        engine: 'mercury-supervisor'
      })
      expect(rig.runtime.isLiveSession('avatar-1')).toBe(true)
      expect(rig.launcher.launch).toHaveBeenCalledTimes(1)
      expect(rig.presence.at(-1)).toBe(false)
      expect(rig.host.journal.queued).toEqual([
        {
          messageId: 'card-1',
          state: 'returned',
          returnedReason: 'Mercury connection changed. Review before sending.'
        }
      ])
      // unmetered new connection refuses delayed wakes
      expect(
        rig.runtime.wake({ batchId: 'batch-after', items: [held], userActions: [], openedAt: 2 })
      ).toBe(false)
      expect(rig.host.sent).toHaveLength(0)
    })

    it('starts on Mercury once connected when its last chat ran on Claude', async () => {
      let connected = false
      const rig = setup({
        mercury: {
          ...mercuryPort({ unattendedReady: false }),
          blocked: () => (connected ? null : 'connection-required')
        },
        saved: savedState({
          status: 'down',
          downReason: 'no-eligible-engine',
          sessionId: 'claude-old',
          engineSessions: { claude: { sessionId: 'claude-old', providerSessionId: 'provider-old' } }
        })
      })

      await rig.runtime.switchMercuryConnection(false, async () => {
        connected = true
      })

      expect(rig.launcher.launch).toHaveBeenCalledTimes(1)
      expect(rig.runtime.state()).toMatchObject({
        status: 'running',
        downReason: null,
        sessionId: 'avatar-1',
        engine: 'mercury-supervisor',
        engineSessions: { claude: { sessionId: 'claude-old' } }
      })
    })

    it('accounts for an idle disabled Avatar across fresh and explicit-history switches', async () => {
      const freshDisabled = setup({
        settings: { enabled: false },
        mercury: mercuryPort(),
        saved: savedState({
          status: 'down',
          downReason: 'disabled',
          sessionId: 'mercury-old',
          engine: 'mercury-supervisor',
          engineSessions: {
            'mercury-supervisor': { sessionId: 'mercury-old', providerSessionId: 'gw-old' }
          }
        })
      })
      freshDisabled.host.journal.queued = [{ messageId: 'card-disabled', state: 'waiting' }]
      expect(await freshDisabled.runtime.switchMercuryConnection(false, async () => {})).toBe(true)
      expect(freshDisabled.runtime.state()).toMatchObject({
        status: 'down',
        downReason: 'disabled',
        sessionId: null
      })
      expect(freshDisabled.launcher.launch).not.toHaveBeenCalled()
      expect(freshDisabled.host.journal.queued[0]?.state).toBe('returned')

      await freshDisabled.runtime.setEnabled(true)
      expect(freshDisabled.launcher.launch).toHaveBeenCalledTimes(1)
      expect(freshDisabled.runtime.state().sessionId).toBe('avatar-1')

      const resumeDisabled = setup({
        settings: { enabled: false },
        mercury: mercuryPort(),
        saved: savedState({
          status: 'down',
          downReason: 'disabled',
          sessionId: 'mercury-kept',
          engine: 'mercury-supervisor'
        })
      })
      expect(await resumeDisabled.runtime.switchMercuryConnection(true, async () => {})).toBe(true)
      expect(resumeDisabled.runtime.state()).toMatchObject({
        status: 'down',
        downReason: 'disabled',
        sessionId: 'mercury-kept'
      })
      await resumeDisabled.runtime.setEnabled(true)
      expect(resumeDisabled.launcher.launch).not.toHaveBeenCalled()
      expect(resumeDisabled.runtime.state()).toMatchObject({
        status: 'running',
        sessionId: 'mercury-kept'
      })
    })

    it('prunes stale pendingWakes from an earlier process on restart so switching is not stuck busy', async () => {
      const rig = setup({
        mercury: mercuryPort(),
        saved: savedState({
          status: 'running',
          sessionId: 'mercury-restarted',
          engine: 'mercury-supervisor',
          pendingWakes: { 'op-rejected': 'batch-old', 'op-completed': 'batch-old-2' }
        })
      })
      rig.host.journal.submissions = [
        {
          clientMessageId: 'op-rejected',
          fence: 7,
          payloadFingerprint: 'fp',
          dispatchState: 'rejected',
          providerItemId: null,
          reason: 'host restarted',
          submittedAt: 1,
          resolvedAt: 2,
          origin: 'host'
        },
        {
          clientMessageId: 'op-completed',
          fence: 7,
          payloadFingerprint: 'fp',
          dispatchState: 'accepted',
          providerItemId: 'row-done',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2,
          origin: 'host'
        }
      ]

      await rig.runtime.start()
      expect(rig.runtime.state().pendingWakes).toEqual({})
      expect(await rig.runtime.switchMercuryConnection(false, async () => {})).toBe(true)
      expect(rig.runtime.state().sessionId).toBe('avatar-1')
    })
  })
})
