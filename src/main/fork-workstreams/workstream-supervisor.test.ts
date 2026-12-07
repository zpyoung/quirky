import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { buildLiaisonPreamble } from '../../shared/fork-workstreams/liaison-preamble'
import { buildOrchestratorPreamble } from '../../shared/fork-workstreams/orchestrator-preamble'
import type { Todo } from '../../shared/fork-workstreams/workstream-types'
import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../shared/notification-settings-types'
import {
  createNotificationDeliveryService,
  getActiveNotificationDeliveryService
} from '../notifications/notification-delivery-service'
import { setWorkspaceQuietPredicate } from '../runtime/workspace-notification-mute'
import { WorkstreamMemberIndex } from './workstream-member-index'
import { createMilestoneNotifier } from './workstream-milestone'
import type { TerminalWorkerWait } from './workstream-service-ports'
import {
  MAX_ORCHESTRATOR_RESTARTS,
  ORCHESTRATOR_DEATH_SETTLE_MS,
  TERMINAL_WAIT_POLL_MS,
  WORKER_EXIT_GRACE_MS,
  type LiaisonPatch
} from './workstream-supervisor'
import {
  HOME,
  UI_WORKSPACE,
  MINUTE,
  LIAISON_SESSION,
  LIAISON_RUN,
  baseWorkstream,
  type Harness,
  build
} from './workstream-supervisor.test-fixture'

function userTodo(overrides: Partial<Todo> = {}): Todo {
  return {
    id: 'todo1',
    text: 'Update the release notes',
    state: 'open',
    ownerSessionId: null,
    createdBy: 'user',
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides
  }
}

describe('WorkstreamSupervisor signals', () => {
  let harness: Harness

  beforeEach(() => {
    harness = build()
    harness.state.workspaceOf.set('worker_ui', { hostId: 'local', workspaceKey: UI_WORKSPACE })
  })

  it('wakes the orchestrator once when a member worker needs input, and collapses a repeat', async () => {
    await harness.supervisor.onWorkerNeedsInput('worker_ui')
    await harness.supervisor.onWorkerNeedsInput('worker_ui')

    expect(harness.messages).toHaveLength(1)
    expect(harness.messages[0]).toMatchObject({
      runId: 'run1',
      signal: { kind: 'worker-needs-input', subject: 'worker_ui' }
    })
  })

  it('wakes again once the earlier signal has been read', async () => {
    await harness.supervisor.onWorkerNeedsInput('worker_ui')
    harness.messages[0].read = true

    await harness.supervisor.onWorkerNeedsInput('worker_ui')

    expect(harness.messages).toHaveLength(2)
  })

  it('does not wake for a session outside the members or for the orchestrator itself', async () => {
    harness.state.workspaceOf.set('stranger', { hostId: 'local', workspaceKey: 'worktree:other' })
    harness.state.workspaceOf.set('orch_0', { hostId: 'local', workspaceKey: UI_WORKSPACE })

    await harness.supervisor.onWorkerNeedsInput('stranger')
    await harness.supervisor.onWorkerNeedsInput('orch_0')

    expect(harness.messages).toEqual([])
  })

  it('wakes once when a member terminal worker starts waiting, and again only after it stops and waits anew', async () => {
    const waiting = (isWaiting: boolean): TerminalWorkerWait[] => [
      { dispatchId: 'disp1', workspaceKey: UI_WORKSPACE, waiting: isWaiting }
    ]
    harness.state.terminalWaits = waiting(true)

    await harness.supervisor.pollTerminalWaits()
    harness.messages[0].read = true
    await harness.supervisor.pollTerminalWaits()

    expect(harness.messages).toHaveLength(1)
    expect(harness.messages[0]).toMatchObject({
      runId: 'run1',
      signal: {
        kind: 'worker-needs-input',
        subject: 'disp1',
        summary: `Worker disp1 in ${UI_WORKSPACE} needs input`
      }
    })

    harness.state.terminalWaits = waiting(false)
    await harness.supervisor.pollTerminalWaits()
    harness.state.terminalWaits = waiting(true)
    await harness.supervisor.pollTerminalWaits()

    expect(harness.messages).toHaveLength(2)
  })

  it('does not wake for a terminal worker that sits outside the members', async () => {
    harness.state.terminalWaits = [
      { dispatchId: 'disp2', workspaceKey: 'worktree:other', waiting: true },
      { dispatchId: 'disp3', workspaceKey: null, waiting: true }
    ]

    await harness.supervisor.pollTerminalWaits()

    expect(harness.messages).toEqual([])
  })

  it('polls terminal workers on a timer once started, and stops when stopped', async () => {
    harness.state.terminalWaits = [
      { dispatchId: 'disp1', workspaceKey: UI_WORKSPACE, waiting: true }
    ]

    await harness.supervisor.start()

    expect(harness.timers.map((timer) => timer.delayMs)).toEqual([TERMINAL_WAIT_POLL_MS])
    await harness.fireTimers()
    expect(harness.messages).toHaveLength(1)
    expect(harness.timers.map((timer) => timer.delayMs)).toEqual([TERMINAL_WAIT_POLL_MS])

    harness.supervisor.stop()

    expect(harness.timers.every((timer) => timer.cancelled)).toBe(true)
  })

  describe('members on a paired runtime', () => {
    const REMOTE = 'runtime:env-1'
    const REMOTE_KEY: WorkspaceKey = 'worktree:remote-wt'

    function addRemoteMember(): void {
      harness.edit((draft) => {
        draft.members.push({
          ...draft.members[0],
          hostId: REMOTE,
          workspaceKey: REMOTE_KEY
        })
      })
    }

    it('detaches a member the runtime confirms gone, noting its changes are unknown', async () => {
      addRemoteMember()
      harness.state.existence.set(`${REMOTE}|${REMOTE_KEY}`, false)
      harness.state.existence.set(`local|${UI_WORKSPACE}`, false)

      await harness.supervisor.reconcileRemoteMembers()

      expect(harness.state.removals).toEqual([
        { worktreeId: 'remote-wt', hostId: REMOTE, changesUnknown: true }
      ])
      expect(harness.current().members.map((member) => member.workspaceKey)).toEqual([UI_WORKSPACE])
    })

    it('leaves a member alone when the runtime is unverified or still has it', async () => {
      addRemoteMember()

      await harness.supervisor.reconcileRemoteMembers()
      harness.advance(2 * MINUTE)
      harness.state.existence.set(`${REMOTE}|${REMOTE_KEY}`, true)
      await harness.supervisor.reconcileRemoteMembers()

      expect(harness.state.removals).toEqual([])
      expect(harness.current().members).toHaveLength(2)
    })

    it('checks at most once a minute', async () => {
      addRemoteMember()
      harness.state.existence.set(`${REMOTE}|${REMOTE_KEY}`, true)
      await harness.supervisor.reconcileRemoteMembers()
      harness.advance(30_000)
      await harness.supervisor.reconcileRemoteMembers()
      harness.advance(31_000)
      await harness.supervisor.reconcileRemoteMembers()

      expect(harness.state.existenceChecks).toEqual([
        `${REMOTE}|${REMOTE_KEY}`,
        `${REMOTE}|${REMOTE_KEY}`
      ])
    })
  })

  it('wakes on a user todo edit with a line that says what changed', () => {
    harness.supervisor.onUserTodoChange('ws1', userTodo())
    harness.supervisor.onUserTodoChange('ws1', null)

    expect(harness.messages.map((message) => message.signal)).toEqual([
      {
        kind: 'todo-changed',
        subject: 'todo1',
        summary: 'You added a todo: Update the release notes'
      },
      { kind: 'todo-changed', subject: 'reorder', summary: 'You reordered the todos' }
    ])
  })

  it('wakes when the user attaches a member, but not when the orchestrator adds one', async () => {
    await harness.supervisor.start()
    const at = '2026-12-02T10:01:00.000Z'
    const member = (workspaceKey: WorkspaceKey, addedBy: 'user' | 'orchestrator') => ({
      ...baseWorkstream().members[0],
      workspaceKey,
      ownership: 'attached' as const,
      addedBy
    })

    harness.edit((draft) => {
      draft.members.push(member('worktree:wt-orchestrator', 'orchestrator'))
      draft.activity.push({
        at,
        kind: 'member-attached',
        summary: 'Attached worktree:wt-orchestrator',
        subject: 'worktree:wt-orchestrator'
      })
    })
    harness.edit((draft) => {
      draft.members.push(member('worktree:wt-user', 'user'))
      draft.activity.push({
        at,
        kind: 'member-attached',
        summary: 'Attached worktree:wt-user',
        subject: 'worktree:wt-user'
      })
    })

    expect(harness.messages.map((message) => message.signal)).toEqual([
      {
        kind: 'member-changed',
        subject: 'worktree:wt-user',
        summary: 'You attached worktree:wt-user'
      }
    ])
  })

  it('wakes for a worker that exited without reporting, but not when its exit was reported', async () => {
    await harness.supervisor.onSessionDeath('worker_ui')
    expect(harness.timers.map((timer) => timer.delayMs)).toEqual([WORKER_EXIT_GRACE_MS])

    harness.state.exitReported = true
    await harness.fireTimers()
    expect(harness.messages).toEqual([])

    await harness.supervisor.onSessionDeath('worker_ui')
    harness.state.exitReported = false
    await harness.fireTimers()
    expect(harness.messages[0].signal).toMatchObject({
      kind: 'worker-stopped',
      subject: 'worker_ui'
    })
  })

  it('tells the escalations when a worker moves on or ends', async () => {
    harness.supervisor.onWorkerTurnProgress('worker_ui')
    await harness.supervisor.onSessionDeath('worker_ui')

    expect(harness.state.escalationEdges).toEqual(['resolved:worker_ui', 'ended:worker_ui'])
  })
})

describe('WorkstreamSupervisor orchestrator supervision', () => {
  let harness: Harness

  async function orchestratorDies(): Promise<void> {
    const session = harness.current().orchestrator.agentSessionId ?? ''
    harness.deadSessions.set(session, { dead: true, ownedElsewhere: false })
    await harness.supervisor.onSessionDeath(session)
    await harness.fireTimers()
  }

  beforeEach(() => {
    harness = build()
  })

  it('resumes the same conversation first and rebinds the Run to the new session (SC-7)', async () => {
    await orchestratorDies()

    expect(harness.orchestratorCalls.resume).toEqual([
      { sessionId: 'orch_1', providerSessionId: 'provider-conv-1' }
    ])
    expect(harness.orchestratorCalls.fresh).toEqual([])
    expect(harness.orchestratorCalls.rebinds).toEqual(['orch_1'])
    expect(harness.current().orchestrator).toMatchObject({
      agentSessionId: 'orch_1',
      providerSessionId: 'provider-conv-1',
      state: 'running'
    })
    expect(harness.current().orchestrator.restarts).toHaveLength(1)
    expect(harness.current().activity.at(-1)).toMatchObject({ kind: 'orchestrator-restarted' })
  })

  it('starts a fresh orchestrator with the restart preamble when the resume fails', async () => {
    harness.state.resumeFails = true

    await orchestratorDies()

    expect(harness.orchestratorCalls.fresh).toEqual([
      {
        sessionId: 'orch_2',
        prompt: buildOrchestratorPreamble({
          workstreamName: 'ACME-412 checkout tax',
          folderPath: '/tmp/home',
          mode: 'restart',
          workerCap: 4
        })
      }
    ])
    expect(harness.orchestratorCalls.rebinds).toEqual(['orch_1', 'orch_2'])
    expect(harness.current().orchestrator).toMatchObject({
      agentSessionId: 'orch_2',
      providerSessionId: null,
      state: 'running'
    })
  })

  it('stops after the fourth death inside ten minutes', async () => {
    for (let death = 0; death < MAX_ORCHESTRATOR_RESTARTS; death += 1) {
      await orchestratorDies()
      expect(harness.current().orchestrator.state).toBe('running')
      harness.advance(MINUTE)
    }

    await orchestratorDies()

    expect(harness.current().orchestrator.state).toBe('stopped')
    expect(harness.orchestratorCalls.rebinds).toHaveLength(MAX_ORCHESTRATOR_RESTARTS)
  })

  it('forgets restarts older than ten minutes', async () => {
    for (let death = 0; death < MAX_ORCHESTRATOR_RESTARTS; death += 1) {
      await orchestratorDies()
      harness.advance(11 * MINUTE)
    }

    await orchestratorDies()

    expect(harness.current().orchestrator.state).toBe('running')
  })

  it('waits out a deliberate close before treating an exit as a death', async () => {
    harness.deadSessions.set('orch_0', { dead: true, ownedElsewhere: false })
    await harness.supervisor.onSessionDeath('orch_0')
    expect(harness.timers.map((timer) => timer.delayMs)).toEqual([ORCHESTRATOR_DEATH_SETTLE_MS])

    harness.edit((draft) => {
      draft.archivedAt = '2026-12-02T10:00:01.000Z'
    })
    await harness.fireTimers()

    expect(harness.orchestratorCalls.resume).toEqual([])
    expect(harness.orchestratorCalls.fresh).toEqual([])
  })

  it('leaves a death to the quit and update resume flow, and never acts during shutdown', async () => {
    harness.deadSessions.set('orch_0', { dead: true, ownedElsewhere: true })
    await harness.supervisor.onSessionDeath('orch_0')
    await harness.fireTimers()
    expect(harness.orchestratorCalls.resume).toEqual([])

    harness.deadSessions.set('orch_0', { dead: true, ownedElsewhere: false })
    harness.state.shuttingDown = true
    await harness.supervisor.onSessionDeath('orch_0')
    await harness.fireTimers()
    expect(harness.orchestratorCalls.resume).toEqual([])
  })

  it('checks every active workstream once at app start', async () => {
    harness.deadSessions.set('orch_0', { dead: true, ownedElsewhere: false })

    await harness.supervisor.checkAll()

    expect(harness.orchestratorCalls.resume).toHaveLength(1)
  })
})

describe('WorkstreamSupervisor liaison', () => {
  let harness: Harness

  async function liaisonDies(): Promise<void> {
    const session = harness.current().liaison?.agentSessionId ?? ''
    harness.deadSessions.set(session, { dead: true, ownedElsewhere: false })
    await harness.supervisor.onSessionDeath(session)
    await harness.fireTimers()
  }

  beforeEach(() => {
    harness = build()
    harness.enableLiaison()
  })

  it('resumes the liaison conversation and rebinds only the liaison Run', async () => {
    await liaisonDies()

    expect(harness.liaisonCalls.resume).toEqual([
      { sessionId: 'orch_1', providerSessionId: 'provider-liaison-1' }
    ])
    expect(harness.liaisonCalls.rebinds).toEqual(['orch_1'])
    expect(harness.current().liaison).toMatchObject({
      agentSessionId: 'orch_1',
      providerSessionId: 'provider-liaison-1',
      state: 'running'
    })
    expect(harness.current().liaison?.restarts).toHaveLength(1)
    expect(harness.current().activity.at(-1)).toMatchObject({ kind: 'liaison-restarted' })
    expect(harness.orchestratorCalls.rebinds).toEqual([])
    expect(harness.current().orchestrator.agentSessionId).toBe('orch_0')
  })

  it('starts a fresh liaison with the restart preamble when the resume fails', async () => {
    harness.state.resumeFails = true

    await liaisonDies()

    expect(harness.liaisonCalls.fresh).toEqual([
      {
        sessionId: 'orch_2',
        prompt: buildLiaisonPreamble({
          workstreamName: 'ACME-412 checkout tax',
          folderPath: '/tmp/home',
          mode: 'restart'
        })
      }
    ])
    expect(harness.current().liaison).toMatchObject({
      agentSessionId: 'orch_2',
      providerSessionId: null,
      state: 'running'
    })
    expect(harness.orchestratorCalls.fresh).toEqual([])
  })

  it('leaves the liaison stopped after the fourth death inside ten minutes', async () => {
    for (let death = 0; death < MAX_ORCHESTRATOR_RESTARTS; death += 1) {
      await liaisonDies()
      expect(harness.current().liaison?.state).toBe('running')
      harness.advance(MINUTE)
    }

    await liaisonDies()

    expect(harness.current().liaison?.state).toBe('stopped')
    expect(harness.liaisonCalls.rebinds).toHaveLength(MAX_ORCHESTRATOR_RESTARTS)
    expect(harness.current().activity.at(-1)).toMatchObject({ kind: 'liaison-restarted' })
  })

  it('counts the two budgets apart, and restarts the orchestrator without touching the liaison', async () => {
    for (let death = 0; death < MAX_ORCHESTRATOR_RESTARTS; death += 1) {
      await liaisonDies()
    }
    const orchestratorSession = harness.current().orchestrator.agentSessionId ?? ''
    harness.deadSessions.set(orchestratorSession, { dead: true, ownedElsewhere: false })

    await harness.supervisor.onSessionDeath(orchestratorSession)
    await harness.fireTimers()

    expect(harness.current().orchestrator.state).toBe('running')
    expect(harness.current().orchestrator.restarts).toHaveLength(1)
    expect(harness.current().liaison?.restarts).toHaveLength(MAX_ORCHESTRATOR_RESTARTS)
  })

  it('does not restart a liaison that was turned off or already stopped', async () => {
    harness.edit((draft) => {
      draft.settings.liaisonEnabled = false
    })
    await liaisonDies()
    harness.edit((draft) => {
      draft.settings.liaisonEnabled = true
      if (draft.liaison) {
        draft.liaison.state = 'stopped'
      }
    })
    await liaisonDies()

    expect(harness.liaisonCalls.resume).toEqual([])
    expect(harness.liaisonCalls.fresh).toEqual([])
  })

  describe('a replacement that is no longer wanted', () => {
    it.each([
      ['resumed', false],
      ['started fresh', true]
    ])('stops a liaison %s when it was turned off meanwhile', async (_name, resumeFails) => {
      harness.state.resumeFails = resumeFails
      harness.duringLaunch(() =>
        harness.edit((draft) => {
          draft.settings.liaisonEnabled = false
          if (draft.liaison) {
            draft.liaison.state = 'stopped'
          }
        })
      )

      await liaisonDies()

      expect(harness.state.stopped).toHaveLength(1)
      expect(harness.current().liaison).toMatchObject({
        agentSessionId: LIAISON_SESSION,
        state: 'stopped'
      })
      expect(harness.current().activity.map((entry) => entry.kind)).not.toContain(
        'liaison-restarted'
      )
    })

    it('stops the replacement when the liaison is turned off after the check and before the commit', async () => {
      const update = harness.service.updateLiaison
      harness.service.updateLiaison = (id: string, patch: LiaisonPatch) => {
        if (patch.state === 'running') {
          harness.edit((draft) => {
            draft.settings.liaisonEnabled = false
            if (draft.liaison) {
              draft.liaison.state = 'stopped'
            }
          })
        }
        return update(id, patch)
      }

      await liaisonDies()

      expect(harness.state.stopped).toEqual(['orch_1'])
      expect(harness.current().liaison).toMatchObject({
        agentSessionId: LIAISON_SESSION,
        state: 'stopped'
      })
    })

    it('stops the replacement of a workstream archived meanwhile', async () => {
      harness.duringLaunch(() =>
        harness.edit((draft) => {
          draft.archivedAt = '2026-12-02T10:01:00.000Z'
        })
      )

      await liaisonDies()

      expect(harness.state.stopped).toEqual(['orch_1'])
      expect(harness.current().liaison?.state).toBe('stopped')
    })

    it('stops the replacement when another liaison took the seat, and leaves that one alone', async () => {
      harness.duringLaunch(() =>
        harness.edit((draft) => {
          if (draft.liaison) {
            draft.liaison.agentSessionId = 'liaison_other'
            draft.liaison.state = 'running'
          }
        })
      )

      await liaisonDies()

      expect(harness.state.stopped).toEqual(['orch_1'])
      expect(harness.current().liaison).toMatchObject({
        agentSessionId: 'liaison_other',
        state: 'running'
      })
    })
  })

  it('starts the liaison of a workstream that was enabled before any seat was saved, at app start', async () => {
    harness.edit((draft) => {
      draft.liaison = null
    })

    await harness.supervisor.checkAll()

    expect(harness.state.launchedLiaison).toEqual(['ws1'])
  })

  it('checks a dead liaison at app start', async () => {
    harness.deadSessions.set(LIAISON_SESSION, { dead: true, ownedElsewhere: false })

    await harness.supervisor.checkAll()

    expect(harness.liaisonCalls.resume).toHaveLength(1)
    expect(harness.orchestratorCalls.resume).toEqual([])
  })

  describe('a liaison persisted before its session existed', () => {
    beforeEach(() => {
      harness.edit((draft) => {
        if (draft.liaison) {
          draft.liaison.state = 'starting'
        }
      })
    })

    it.each(['starting', 'restarting', 'running'] as const)(
      'is restarted at app start when its session was never created, as %s',
      async (liaisonState) => {
        harness.edit((draft) => {
          if (draft.liaison) {
            draft.liaison.state = liaisonState
          }
        })
        harness.state.sessionRecords.set(LIAISON_SESSION, false)

        await harness.supervisor.checkAll()

        expect(harness.liaisonCalls.resume.length + harness.liaisonCalls.fresh.length).toBe(1)
        expect(harness.current().liaison).toMatchObject({
          agentSessionId: 'orch_1',
          state: 'running'
        })
        expect(harness.current().liaison?.restarts).toHaveLength(1)
      }
    )

    it('is left stopped when the restart fails too', async () => {
      harness.state.sessionRecords.set(LIAISON_SESSION, false)
      harness.state.resumeFails = true
      harness.state.freshFails = true

      await harness.supervisor.checkAll()

      expect(harness.current().liaison?.state).toBe('stopped')
    })

    it.each([
      ['exists', true],
      ['cannot be read yet', null]
    ])('is left alone when its session record %s', async (_name, exists) => {
      if (exists !== null) {
        harness.state.sessionRecords.set(LIAISON_SESSION, exists)
      }

      await harness.supervisor.checkAll()

      expect(harness.liaisonCalls.resume).toEqual([])
      expect(harness.liaisonCalls.fresh).toEqual([])
      expect(harness.current().liaison?.state).toBe('starting')
    })

    it('is not restarted when the liaison is disabled', async () => {
      harness.state.sessionRecords.set(LIAISON_SESSION, false)
      harness.edit((draft) => {
        draft.settings.liaisonEnabled = false
      })

      await harness.supervisor.checkAll()

      expect(harness.liaisonCalls.fresh).toEqual([])
      expect(harness.liaisonCalls.resume).toEqual([])
    })
  })

  it('does not overwrite a newer liaison when a stale automatic restart fails', async () => {
    harness.state.resumeFails = true
    harness.state.freshFails = true
    harness.duringLaunch(() =>
      harness.edit((draft) => {
        if (draft.liaison) {
          draft.liaison = {
            ...draft.liaison,
            agentSessionId: 'liaison_new',
            runId: 'liaison_run_2',
            state: 'running',
            restarts: []
          }
        }
      })
    )

    await liaisonDies()

    expect(harness.current().liaison).toMatchObject({
      agentSessionId: 'liaison_new',
      runId: 'liaison_run_2',
      state: 'running'
    })
    expect(harness.current().activity.map((entry) => entry.kind)).not.toContain('liaison-restarted')
  })

  it('never takes the liaison or the orchestrator for a member worker', async () => {
    harness.state.workspaceOf.set(LIAISON_SESSION, { hostId: 'local', workspaceKey: UI_WORKSPACE })
    harness.state.workspaceOf.set('orch_0', { hostId: 'local', workspaceKey: UI_WORKSPACE })

    await harness.supervisor.onWorkerNeedsInput(LIAISON_SESSION)
    await harness.supervisor.onWorkerNeedsInput('orch_0')

    expect(harness.messages).toEqual([])
  })

  describe('signals', () => {
    it('delivers a liaison signal to the liaison Run and an orchestrator signal to the workstream Run', () => {
      harness.supervisor.signal(
        'ws1',
        { kind: 'orchestrator-report', subject: 'r1', summary: 'Report: done' },
        'liaison'
      )
      harness.supervisor.signal('ws1', {
        kind: 'liaison-directive',
        subject: 'd1',
        summary: 'Directive: hold'
      })

      expect(harness.messages.map((message) => [message.runId, message.signal.kind])).toEqual([
        [LIAISON_RUN, 'orchestrator-report'],
        ['run1', 'liaison-directive']
      ])
    })

    it.each(['stopped', 'disabled'] as const)(
      'drops a wake for a liaison that is %s, and delivers it again once it runs',
      (way) => {
        const wake = { kind: 'decision-answered', subject: 'd1', summary: 'Decision 1' } as const
        harness.edit((draft) => {
          if (way === 'disabled') {
            draft.settings.liaisonEnabled = false
          } else if (draft.liaison) {
            draft.liaison.state = 'stopped'
          }
        })

        harness.supervisor.signal('ws1', wake, 'liaison')

        expect(harness.messages).toEqual([])

        harness.edit((draft) => {
          draft.settings.liaisonEnabled = true
          if (draft.liaison) {
            draft.liaison.state = 'running'
          }
        })
        harness.supervisor.signal('ws1', wake, 'liaison')

        expect(harness.messages.map((message) => message.runId)).toEqual([LIAISON_RUN])
      }
    )

    it('does nothing for the liaison when the workstream has no liaison Run', () => {
      const bare = build()

      bare.supervisor.signal(
        'ws1',
        { kind: 'orchestrator-report', subject: 'r1', summary: 'Report: done' },
        'liaison'
      )

      expect(bare.messages).toEqual([])
    })

    it('keeps distinct liaison messages with the same subject, and still collapses the #768 kinds', () => {
      const report = { kind: 'orchestrator-report', subject: 'same', summary: 'Report' } as const
      harness.supervisor.signal('ws1', report, 'liaison')
      harness.supervisor.signal('ws1', report, 'liaison')
      const wake = { kind: 'worker-needs-input', subject: 'w1', summary: 'Needs input' } as const
      harness.supervisor.signal('ws1', wake)
      harness.supervisor.signal('ws1', wake)

      expect(harness.messages.map((message) => message.signal.kind)).toEqual([
        'orchestrator-report',
        'orchestrator-report',
        'worker-needs-input'
      ])
    })

    it('carries the envelope through to the mailbox', () => {
      const envelope = {
        kind: 'decision-requested',
        threadId: 'dec_1',
        refs: { todoIds: [], workerSessionIds: [], decisionIds: ['dec_1'] },
        body: 'Which branch?'
      }

      harness.supervisor.signal(
        'ws1',
        { kind: 'decision-requested', subject: 'dec_1', summary: 'Decision 1', envelope },
        'liaison'
      )

      expect(harness.messages[0].signal.envelope).toEqual(envelope)
    })
  })
})

describe('workstream notification behavior', () => {
  const settings: NotificationSettings = {
    enabled: true,
    agentTaskComplete: true,
    terminalBell: true,
    suppressWhenFocused: false,
    customSoundId: 'system',
    customSoundPath: null,
    customSoundVolume: 1,
    mutedNotificationSourceIds: [],
    notifyHiddenWorkspaces: true
  }

  function buildDelivery() {
    const deliverNative = vi.fn(() => ({ delivered: true }) as const)
    const dispatchMobileNotification = vi.fn()
    let now = 0
    const service = createNotificationDeliveryService({
      readNotificationSettings: () => settings,
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      setTrayAttention: vi.fn(),
      isNotificationSupported: () => true,
      dispatchMobileNotification,
      readAuthorizationStatus: () => Promise.resolve('authorized'),
      recordDeliveryOutcome: vi.fn(),
      deliverNative,
      platform: 'linux',
      now: () => (now += 60_000)
    })
    return { service, deliverNative, dispatchMobileNotification }
  }

  afterEach(() => {
    setWorkspaceQuietPredicate(null)
  })

  it('mutes a member worker finishing, while the orchestrator and escalations still notify', async () => {
    const fake = build()
    const members = new WorkstreamMemberIndex(fake.service)
    await members.start()
    setWorkspaceQuietPredicate((workspaceId) => members.isMemberWorkspace(workspaceId))
    const { service, deliverNative } = buildDelivery()
    const finished = (worktreeId: string): NotificationDispatchRequest => ({
      source: 'agent-task-complete',
      worktreeId,
      worktreeLabel: worktreeId,
      agentState: 'done'
    })

    expect(service.dispatch(finished('wt-ui'))).toEqual({ delivered: false, reason: 'host-muted' })
    expect(service.dispatch(finished('folder:home1'))).toEqual({ delivered: true })
    expect(
      service.dispatch({
        source: 'pending-ask',
        worktreeId: 'wt-ui',
        title: 'A worker needs you',
        body: 'Allow decimal.js?'
      })
    ).toEqual({ delivered: true })
    expect(deliverNative).toHaveBeenCalledTimes(2)
  })

  it('delivers a milestone through the notification service as workstream-milestone', () => {
    const { service, deliverNative, dispatchMobileNotification } = buildDelivery()
    expect(getActiveNotificationDeliveryService()).toBe(service)

    createMilestoneNotifier({ sender: getActiveNotificationDeliveryService, now: () => 42 })(
      baseWorkstream(),
      'Tax rows render in the order summary'
    )

    expect(deliverNative).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'workstream-milestone', worktreeId: HOME }),
      {
        title: 'ACME-412 checkout tax: milestone',
        body: 'Tax rows render in the order summary'
      },
      settings
    )
    expect(dispatchMobileNotification).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'plugin', body: 'Tax rows render in the order summary' })
    )
  })
})
