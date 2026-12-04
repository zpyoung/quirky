import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { LIAISON_ENVELOPE_BODY_MAX } from '../../shared/fork-workstreams/workstream-decision-types'
import {
  LIAISON_SUMMARY_PART_MAX,
  LIAISON_SUMMARY_VERSION_CAP
} from '../../shared/fork-workstreams/liaison-summary-schema'
import type { LiaisonSignal } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Todo, TrackerRef, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { MemberEvidence } from './workstream-close'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'
import type { WorkstreamSignal } from './workstream-supervisor'

type LaunchArgs = Parameters<WorkstreamPorts['launchOrchestrator']>[0]

const ACME: TrackerRef = {
  provider: 'jira',
  key: 'ACME-412',
  url: 'https://acme.example/browse/ACME-412',
  title: 'Charge sales tax at checkout'
}

const SAFE_EVIDENCE: MemberEvidence = {
  exists: true,
  dirtyFileCount: 0,
  unpushedCommitCount: 0,
  review: 'merged'
}

type HarnessState = {
  store: WorkstreamStore
  root: string
  launches: LaunchArgs[]
  removed: string[]
  stopped: string[]
  runs: { coordinatorSessionId: string; workstreamId?: string; runId: string }[]
  existing: Set<string>
  sessionWorkspaces: Map<string, { hostId: string; workspaceKey: WorkspaceKey }>
  attached: { path: string; destinationRoot: string }[]
  evidence: Map<string, MemberEvidence>
  todoChanges: { id: string; todo: Todo | null }[]
  signals: {
    id: string
    signal: WorkstreamSignal | LiaisonSignal
    target: 'orchestrator' | 'liaison'
  }[]
  milestones: string[]
}

type Harness = HarnessState & { service: WorkstreamService }

describe('WorkstreamService', () => {
  let root: string
  let sessionCounter: number
  let runCounter: number

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-service-'))
    sessionCounter = 0
    runCounter = 0
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function build(
    overrides: Partial<WorkstreamPorts> = {},
    options: { hostId?: string; store?: WorkstreamStore } = {}
  ): Harness {
    const store = options.store ?? new WorkstreamStore(join(root, 'profile', 'workstreams'))
    const harness: HarnessState = {
      store,
      root,
      launches: [],
      removed: [],
      stopped: [],
      runs: [],
      existing: new Set(),
      sessionWorkspaces: new Map(),
      attached: [],
      evidence: new Map(),
      todoChanges: [],
      signals: [],
      milestones: []
    }
    const ports: WorkstreamPorts = {
      workspaceDir: () => join(root, 'quirky', 'workspaces'),
      branchPrefix: () => Promise.resolve('you'),
      fetchTracker: () => Promise.resolve({ description: 'Tax per region.' }),
      ensureProjectGroup: () => Promise.resolve('group-1'),
      createFolderWorkspace: () => Promise.resolve({ id: `fw-${(sessionCounter += 1)}` }),
      removeFolderWorkspace: () => Promise.resolve(),
      mintOrchestratorSessionId: (agent) => `${agent}_session_${(runCounter += 1)}`,
      createRun: ({ coordinatorSessionId, workstreamId }) => {
        const runId = `run_${harness.runs.length + 1}`
        harness.runs.push({ coordinatorSessionId, workstreamId, runId })
        return runId
      },
      launchOrchestrator: (args) => {
        harness.launches.push(args)
        return Promise.resolve()
      },
      stopOrchestrator: (sessionId) => {
        harness.stopped.push(sessionId)
        return Promise.resolve()
      },
      removeMember: (row) => {
        harness.removed.push(row.workspaceKey)
        return Promise.resolve()
      },
      memberExists: (row) => Promise.resolve(harness.existing.has(row.workspaceKey)),
      repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
      sessionWorkspace: (sessionId) =>
        Promise.resolve(harness.sessionWorkspaces.get(sessionId) ?? null),
      attachDestination: (row) =>
        Promise.resolve({
          workspaceRoot: join(root, 'workers', row.workspaceKey.replace(/\W/g, '_')),
          writeFileBase64: (path) => {
            harness.attached.push({ path, destinationRoot: row.workspaceKey })
            return Promise.resolve()
          },
          excludeFromGit: () => Promise.resolve()
        }),
      readMemberEvidence: (row) =>
        Promise.resolve(harness.evidence.get(row.workspaceKey) ?? SAFE_EVIDENCE),
      liveWorkerCount: () => 2,
      ...overrides
    }
    const service = new WorkstreamService({
      store,
      ports,
      ...(options.hostId ? { hostId: options.hostId } : {}),
      onUserTodoChange: (id, todo) => harness.todoChanges.push({ id, todo }),
      onMilestone: (_workstream, text) => harness.milestones.push(text),
      onSignal: (id, signal, target) => harness.signals.push({ id, signal, target })
    })
    return { ...harness, service }
  }

  async function createAcme(harness: Harness): Promise<Workstream> {
    return harness.service.create({ tracker: ACME, orchestratorAgent: 'claude' })
  }

  describe('create', () => {
    it('links the ticket, seeds the docs, runs the orchestrator and lists the workstream (SC-1)', async () => {
      const harness = build()

      const created = await createAcme(harness)

      expect(created).toMatchObject({
        name: 'ACME-412 Charge sales tax at checkout',
        tracker: ACME,
        ownerHostId: 'local',
        branchBase: 'you/acme-412-charge-sales-tax-at-checkout',
        orchestrator: { agent: 'claude', state: 'running' },
        members: []
      })
      expect(created.home).toMatchObject({
        hostId: 'local',
        projectGroupId: 'group-1',
        folderPath: join(root, 'quirky', 'workstreams', created.slug)
      })
      expect(created.home.workspaceKey).toMatch(/^folder:fw-/)
      expect(readdirSync(created.home.folderPath).toSorted()).toEqual([
        'brief.md',
        'log.md',
        'plan.md'
      ])
      expect(readFileSync(join(created.home.folderPath, 'brief.md'), 'utf8')).toContain(
        'Tax per region.'
      )
      expect(harness.runs).toEqual([
        {
          runId: created.runId,
          workstreamId: created.id,
          coordinatorSessionId: created.orchestrator.agentSessionId
        },
        {
          runId: created.liaison?.runId,
          workstreamId: undefined,
          coordinatorSessionId: created.liaison?.agentSessionId
        }
      ])
      expect(harness.launches).toHaveLength(2)
      expect(harness.launches[0]).toMatchObject({
        agent: 'claude',
        homeWorkspaceKey: created.home.workspaceKey,
        sessionId: created.orchestrator.agentSessionId
      })
      expect(harness.launches[1]).toMatchObject({
        sessionId: created.liaison?.agentSessionId,
        role: 'liaison'
      })
      expect(harness.launches[0].prompt).toContain('You are the orchestrator for a workstream')
      expect(harness.launches[0].prompt).toContain('Tax per region.')
      const listed = await harness.service.list({})
      expect(listed.map((row) => [row.id, row.liveWorkerCount])).toEqual([[created.id, 2]])
    })

    it('names a workstream without a ticket from the given name', async () => {
      const harness = build()

      const created = await harness.service.create({ name: 'Cleanup', orchestratorAgent: 'codex' })

      expect(created).toMatchObject({ name: 'Cleanup', tracker: null, slug: 'cleanup' })
    })

    it('gives a second workstream with the same slug a -2 folder', async () => {
      const harness = build()
      const first = await harness.service.create({ name: 'Cleanup', orchestratorAgent: 'claude' })
      const second = await harness.service.create({ name: 'Cleanup', orchestratorAgent: 'claude' })

      expect([first.slug, second.slug]).toEqual(['cleanup', 'cleanup-2'])
    })

    it('persists the record before the orchestrator launches', async () => {
      const harness = build()
      let seenOnDisk: Workstream | undefined
      const watching = build(
        {
          launchOrchestrator: () => {
            seenOnDisk ??= new WorkstreamStore(harness.store.directory).loadAll()[0]
            return Promise.resolve()
          }
        },
        { store: harness.store }
      )

      await createAcme(watching)

      expect(seenOnDisk).toMatchObject({ orchestrator: { state: 'starting' }, runId: 'run_1' })
    })

    it('keeps the record and marks the orchestrator stopped when the launch fails', async () => {
      const harness = build({
        launchOrchestrator: () => Promise.reject(new Error('no agent binary'))
      })

      const created = await createAcme(harness)

      expect(created.orchestrator.state).toBe('stopped')
      expect(created.activity.at(-1)?.summary).toContain('no agent binary')
      expect(new WorkstreamStore(harness.store.directory).loadAll()).toHaveLength(1)
    })

    it('refuses a ticket that an active workstream already tracks', async () => {
      const harness = build()
      const first = await createAcme(harness)

      await expect(createAcme(harness)).rejects.toMatchObject({
        reason: 'tracker_already_linked',
        data: { workstreamId: first.id }
      })
      expect(await harness.service.list({})).toHaveLength(1)
    })

    it('allows the ticket again once the first workstream is archived', async () => {
      const harness = build()
      const first = await createAcme(harness)
      await harness.service.closeCommit(first.id, { removeWorkspaceKeys: [] })

      await expect(createAcme(harness)).resolves.toMatchObject({ tracker: ACME })
    })

    it('refuses a ticket that does not exist, creating nothing', async () => {
      const harness = build({ fetchTracker: () => Promise.resolve(null) })

      await expect(createAcme(harness)).rejects.toMatchObject({ reason: 'tracker_not_found' })
      expect(harness.launches).toEqual([])
      expect(await harness.service.list({})).toEqual([])
    })

    it('needs a name or a ticket', async () => {
      const harness = build()

      await expect(
        harness.service.create({ name: '   ', orchestratorAgent: 'claude' })
      ).rejects.toMatchObject({ reason: 'workstream_name_required' })
    })

    it('removes the folder and the home workspace when creation fails before the record is saved', async () => {
      const removed: string[] = []
      const harness = build({
        removeFolderWorkspace: (id) => {
          removed.push(id)
          return Promise.resolve()
        },
        createRun: () => {
          throw new Error('orchestration database unavailable')
        }
      })

      await expect(
        harness.service.create({ name: 'Cleanup', orchestratorAgent: 'claude' })
      ).rejects.toThrow('orchestration database unavailable')

      expect(removed).toHaveLength(1)
      expect(readdirSync(join(root, 'quirky', 'workstreams'))).toEqual([])
    })
  })

  describe('members', () => {
    it('refuses a workspace that another active workstream holds, and frees it on archive', async () => {
      const harness = build()
      const first = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const second = await harness.service.create({ name: 'Two', orchestratorAgent: 'claude' })
      const target = { hostId: 'local', workspaceKey: 'worktree:repo::/w/api' as const }
      await harness.service.attachMember(first.id, target)

      await expect(harness.service.attachMember(second.id, target)).rejects.toMatchObject({
        reason: 'workspace_in_other_workstream',
        data: { workstreamId: first.id }
      })
      await harness.service.closeCommit(first.id, { removeWorkspaceKeys: [] })

      const attached = await harness.service.attachMember(second.id, target)
      expect(attached.members.map((row) => row.workspaceKey)).toEqual([target.workspaceKey])
    })

    it('refuses another workstream attaching a home folder', async () => {
      const harness = build()
      const first = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const second = await harness.service.create({ name: 'Two', orchestratorAgent: 'claude' })

      await expect(
        harness.service.attachMember(second.id, {
          hostId: 'local',
          workspaceKey: first.home.workspaceKey
        })
      ).rejects.toMatchObject({ reason: 'workspace_in_other_workstream' })
    })

    it('records attach and detach as activity, and logs the detach of an owned member', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const key = 'worktree:repo::/w/api' as const
      await harness.service.registerOwnedMember(created.id, {
        hostId: 'local',
        workspaceKey: key,
        branch: null
      })

      const detached = await harness.service.detachMember(created.id, {
        hostId: 'local',
        workspaceKey: key
      })

      expect(detached.members).toEqual([])
      expect(detached.activity.map((entry) => entry.kind)).toEqual(
        expect.arrayContaining(['worktree-created', 'member-detached'])
      )
      expect(readFileSync(join(created.home.folderPath, 'log.md'), 'utf8')).toContain(
        `Detached owned member ${key}`
      )
    })

    it('refuses mutation of an archived workstream', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [] })

      await expect(
        harness.service.attachMember(created.id, {
          hostId: 'local',
          workspaceKey: 'worktree:repo::/w/a'
        })
      ).rejects.toMatchObject({ reason: 'workstream_archived' })
      await expect(
        harness.service.addTodo(created.id, { text: 'x', by: 'user' })
      ).rejects.toMatchObject({
        reason: 'workstream_archived'
      })
    })

    it('refuses a call on a host that does not own the workstream', async () => {
      const first = build()
      const created = await first.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const otherHost = build({}, { hostId: 'runtime:other', store: first.store })

      await expect(
        otherHost.service.updateSettings(created.id, { workerCap: 2 })
      ).rejects.toMatchObject({
        reason: 'not_owner'
      })
      expect(() => otherHost.service.get(created.id)).toThrowError(/owned by another host/)
    })

    it('reports an unknown workstream', async () => {
      const harness = build()

      expect(() => harness.service.get('ws_missing')).toThrowError(/No workstream/)
      await expect(harness.service.closePreview('ws_missing')).rejects.toMatchObject({
        reason: 'workstream_not_found'
      })
    })
  })

  describe('settings', () => {
    it.each([0, 17, 2.5])(
      'refuses a worker cap of %s and leaves the record unchanged',
      async (cap) => {
        const harness = build()
        const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })

        await expect(
          harness.service.updateSettings(created.id, { workerCap: cap })
        ).rejects.toMatchObject({
          reason: 'invalid_worker_cap'
        })
        expect(harness.service.get(created.id).workstream.settings.workerCap).toBe(4)
      }
    )

    it('saves a valid cap and default agent', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })

      const updated = await harness.service.updateSettings(created.id, {
        workerCap: 8,
        defaultWorkerAgent: 'codex'
      })

      expect(updated.settings).toEqual({
        workerCap: 8,
        defaultWorkerAgent: 'codex',
        liaisonEnabled: true
      })
    })
  })

  describe('orchestrator record', () => {
    it('records the new session and restarts, leaving agent, model and Run alone', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const changes: string[] = []
      harness.service.onChanged((id) => changes.push(id))

      const updated = await harness.service.updateOrchestrator(created.id, {
        agentSessionId: 'claude_session_9',
        providerSessionId: 'provider-1',
        state: 'restarting',
        restarts: ['2026-12-02T10:00:00.000Z']
      })

      expect(updated.orchestrator).toEqual({
        ...created.orchestrator,
        agentSessionId: 'claude_session_9',
        providerSessionId: 'provider-1',
        state: 'restarting',
        restarts: ['2026-12-02T10:00:00.000Z']
      })
      expect(updated.runId).toBe(created.runId)
      expect(harness.service.get(created.id).workstream.orchestrator.state).toBe('restarting')
      expect(changes).toEqual([created.id])
    })

    it('changes only the fields named, and refuses an archived workstream', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })

      const updated = await harness.service.updateOrchestrator(created.id, { state: 'stopped' })

      expect(updated.orchestrator).toEqual({ ...created.orchestrator, state: 'stopped' })
      await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [] })
      await expect(
        harness.service.updateOrchestrator(created.id, { state: 'running' })
      ).rejects.toMatchObject({ reason: 'workstream_archived' })
    })
  })

  describe('todos', () => {
    it('wakes the supervisor for a user add, edit and reorder, but not for the orchestrator (SC-14)', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })

      const withUserTodo = await harness.service.addTodo(created.id, {
        text: 'Update the release notes',
        by: 'user'
      })
      const userTodo = withUserTodo.todos[0]
      await harness.service.addTodo(created.id, { text: 'Wire the webhook', by: 'orchestrator' })
      await harness.service.updateTodo(created.id, userTodo.id, { state: 'done' }, 'user')
      await harness.service.updateTodo(created.id, userTodo.id, { state: 'open' }, 'orchestrator')
      const ids = harness.service.get(created.id).workstream.todos.map((todo) => todo.id)
      await harness.service.reorderTodos(created.id, ids.toReversed(), 'user')

      expect(harness.todoChanges.map((change) => change.todo?.state ?? null)).toEqual([
        'open',
        'done',
        null
      ])
      expect(harness.todoChanges.every((change) => change.id === created.id)).toBe(true)
      expect(
        harness.service
          .get(created.id)
          .workstream.activity.filter((entry) => entry.kind === 'todo-changed')
      ).toHaveLength(5)
    })

    it('starts a todo unassigned and records who created it', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })

      const updated = await harness.service.addTodo(created.id, { text: '  Ship it  ', by: 'user' })

      expect(updated.todos).toMatchObject([
        { text: 'Ship it', state: 'open', ownerSessionId: null, createdBy: 'user' }
      ])
    })

    it('refuses an unknown todo and a reorder that is not the exact set, changing nothing', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const withTodos = await harness.service.addTodo(created.id, { text: 'a', by: 'user' })
      const [first] = withTodos.todos
      await harness.service.addTodo(created.id, { text: 'b', by: 'user' })

      await expect(
        harness.service.updateTodo(created.id, 'todo_nope', { state: 'done' })
      ).rejects.toMatchObject({ reason: 'todo_not_found' })
      await expect(harness.service.reorderTodos(created.id, [first.id])).rejects.toMatchObject({
        reason: 'todo_ids_mismatch'
      })
      await expect(
        harness.service.reorderTodos(created.id, [first.id, first.id])
      ).rejects.toMatchObject({ reason: 'todo_ids_mismatch' })
      expect(harness.service.get(created.id).workstream.todos.map((todo) => todo.text)).toEqual([
        'a',
        'b'
      ])
    })
  })

  describe('activity', () => {
    it('drops the oldest entries past 500', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const entry = (index: number) => ({
        at: '2026-12-01T00:00:00.000Z',
        kind: 'milestone' as const,
        summary: `entry ${index}`,
        subject: null
      })
      await harness.store.save({
        ...harness.service.get(created.id).workstream,
        activity: Array.from({ length: 495 }, (_, index) => entry(index))
      })
      const reloaded = build({}, { store: harness.store })

      for (let index = 495; index < 505; index += 1) {
        await reloaded.service.appendActivity(created.id, entry(index))
      }

      const { activity } = reloaded.service.get(created.id).workstream
      expect(activity).toHaveLength(500)
      expect(activity[0].summary).toBe('entry 5')
      expect(activity.at(-1)?.summary).toBe('entry 504')
    })

    it('tells subscribers which workstream changed, after the record is saved', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const seen: string[] = []
      const unsubscribe = harness.service.onChanged((id) => seen.push(id))

      await harness.service.log(created.id, 'chose approach B')
      unsubscribe()
      await harness.service.log(created.id, 'not heard')

      expect(seen).toEqual([created.id])
      expect(readFileSync(join(created.home.folderPath, 'log.md'), 'utf8')).toContain(
        'chose approach B'
      )
    })
  })

  describe('close and reopen', () => {
    const api = 'worktree:repo::/w/api' as const
    const web = 'worktree:repo::/w/web' as const
    const docs = 'folder:docs' as const

    async function withMembers(harness: Harness): Promise<Workstream> {
      const created = await createAcme(harness)
      await harness.service.registerOwnedMember(created.id, {
        hostId: 'local',
        workspaceKey: api,
        branch: 'b'
      })
      await harness.service.registerOwnedMember(created.id, {
        hostId: 'local',
        workspaceKey: web,
        branch: 'b-2'
      })
      await harness.service.attachMember(created.id, { hostId: 'local', workspaceKey: docs })
      return created
    }

    it('shows the evidence the user decides from (SC-9)', async () => {
      const harness = build()
      const created = await withMembers(harness)
      harness.evidence.set(web, { ...SAFE_EVIDENCE, unpushedCommitCount: 3 })

      const preview = await harness.service.closePreview(created.id)

      expect(preview.members.map((row) => [row.member.workspaceKey, row.preselectRemove])).toEqual([
        [api, true],
        [web, false],
        [docs, false]
      ])
    })

    it('removes only the checked owned worktrees, detaches the rest and archives (SC-9)', async () => {
      const harness = build()
      const created = await withMembers(harness)

      const closed = await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [api] })

      expect(harness.removed).toEqual([api])
      expect(harness.stopped).toEqual([
        created.orchestrator.agentSessionId,
        created.liaison?.agentSessionId
      ])
      expect(closed.archivedAt).not.toBeNull()
      expect(closed.orchestrator.state).toBe('stopped')
      expect(closed.members.map((row) => row.workspaceKey)).toEqual([web, docs])
      expect(closed.activity.map((entry) => entry.kind)).toEqual(
        expect.arrayContaining(['worktree-removed', 'member-detached', 'closed'])
      )
      expect(await harness.service.list({})).toEqual([])
      expect((await harness.service.list({ archived: true })).map((row) => row.id)).toEqual([
        created.id
      ])
    })

    it('records what a forced removal discards, in the activity and in log.md (SC-11)', async () => {
      const harness = build()
      const created = await withMembers(harness)
      harness.evidence.set(web, { ...SAFE_EVIDENCE, dirtyFileCount: 2 })

      const closed = await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [web] })

      expect(closed.activity.find((entry) => entry.kind === 'worktree-removed')?.summary).toBe(
        `Removed ${web} (2 modified files discarded)`
      )
      expect(readFileSync(join(created.home.folderPath, 'log.md'), 'utf8')).toContain(
        '2 modified files discarded'
      )
    })

    it('refuses to remove an attached member and changes nothing', async () => {
      const harness = build()
      const created = await withMembers(harness)

      await expect(
        harness.service.closeCommit(created.id, { removeWorkspaceKeys: [api, docs] })
      ).rejects.toMatchObject({ reason: 'cannot_remove_attached' })

      expect(harness.removed).toEqual([])
      expect(harness.service.get(created.id).workstream.archivedAt).toBeNull()
    })

    it('stays active with the removals so far when a removal fails', async () => {
      let attempts = 0
      const harness = build({
        removeMember: () => {
          attempts += 1
          return attempts === 2 ? Promise.reject(new Error('worktree is busy')) : Promise.resolve()
        }
      })
      const created = await withMembers(harness)

      await expect(
        harness.service.closeCommit(created.id, { removeWorkspaceKeys: [api, web] })
      ).rejects.toThrow('worktree is busy')

      const { workstream } = harness.service.get(created.id)
      expect(workstream.archivedAt).toBeNull()
      expect(workstream.members.map((row) => row.workspaceKey)).toEqual([web, docs])
    })

    it('rejoins members still on disk, drops the missing and starts a fresh orchestrator (SC-10)', async () => {
      const harness = build()
      const created = await withMembers(harness)
      await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [] })
      harness.existing.add(web)
      harness.existing.add(docs)

      const reopened = await harness.service.reopen(created.id)

      expect(reopened.archivedAt).toBeNull()
      expect(reopened.members.map((row) => [row.workspaceKey, row.ownership])).toEqual([
        [web, 'owned'],
        [docs, 'attached']
      ])
      expect(reopened.activity.map((entry) => entry.kind)).toEqual(
        expect.arrayContaining(['member-detached', 'reopened'])
      )
      expect(reopened.runId).not.toBe(created.runId)
      expect(reopened.orchestrator.state).toBe('running')
      expect(reopened.orchestrator.agentSessionId).not.toBe(created.orchestrator.agentSessionId)
      expect(harness.runs.at(-2)).toMatchObject({
        runId: reopened.runId,
        coordinatorSessionId: reopened.orchestrator.agentSessionId
      })
      expect(harness.launches.at(-2)?.prompt).toContain('replacing an earlier one')
      expect(harness.service.workerHooks().workstreamForRun(created.runId)).toBeNull()
      expect(harness.service.workerHooks().workstreamForRun(reopened.runId)).toEqual({
        workstreamId: created.id,
        workerCap: 4
      })
    })

    it('does not reopen a member another workstream took in the meantime', async () => {
      const harness = build()
      const created = await withMembers(harness)
      await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [] })
      const other = await harness.service.create({ name: 'Other', orchestratorAgent: 'claude' })
      await harness.service.attachMember(other.id, { hostId: 'local', workspaceKey: docs })
      harness.existing.add(docs)
      harness.existing.add(web)

      const reopened = await harness.service.reopen(created.id)

      expect(reopened.members.map((row) => row.workspaceKey)).toEqual([web])
    })

    it('refuses to reopen an active workstream', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })

      await expect(harness.service.reopen(created.id)).rejects.toMatchObject({
        reason: 'workstream_not_archived'
      })
    })
  })

  describe('attached files', () => {
    it('copies a file for a worker in a member workspace', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const key = 'worktree:repo::/w/api' as const
      await harness.service.registerOwnedMember(created.id, {
        hostId: 'local',
        workspaceKey: key,
        branch: null
      })
      harness.sessionWorkspaces.set('claude_worker1', { hostId: 'local', workspaceKey: key })
      writeFileSync(join(created.home.folderPath, 'rates.csv'), 'eu,0.2\n')

      const result = await harness.service.attachFile(created.id, {
        workerSessionId: 'claude_worker1',
        path: 'rates.csv'
      })

      expect(result.destinationPath).toMatch(/\.quirky\/workstream\/rates\.csv$/)
      expect(harness.attached).toHaveLength(1)
    })

    it('refuses a worker outside the members', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      harness.sessionWorkspaces.set('claude_stranger', {
        hostId: 'local',
        workspaceKey: 'worktree:repo::/w/elsewhere'
      })

      await expect(
        harness.service.attachFile(created.id, { workerSessionId: 'claude_stranger', path: 'x' })
      ).rejects.toMatchObject({ reason: 'worker_not_member' })
      await expect(
        harness.service.attachFile(created.id, { workerSessionId: 'claude_unknown', path: 'x' })
      ).rejects.toMatchObject({ reason: 'worker_not_member' })
    })
  })

  describe('orchestration hooks', () => {
    it('treats only the home folder and members as inside the workstream', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      await harness.service.registerOwnedMember(created.id, {
        hostId: 'local',
        workspaceKey: 'worktree:repo::/w/api',
        branch: null
      })
      const hooks = harness.service.workerHooks()
      const homeId = created.home.workspaceKey.slice('folder:'.length)

      expect(hooks.isMemberOrHome(created.id, { hostId: 'local', worktreeId: homeId })).toBe(true)
      expect(
        hooks.isMemberOrHome(created.id, { hostId: 'local', worktreeId: 'repo::/w/api' })
      ).toBe(true)
      expect(
        hooks.isMemberOrHome(created.id, { hostId: 'local', worktreeId: 'repo::/w/other' })
      ).toBe(false)
      expect(
        hooks.isMemberOrHome(created.id, { hostId: 'ssh:box', worktreeId: 'repo::/w/api' })
      ).toBe(false)
      expect(hooks.isMemberOrHome('ws_missing', { hostId: 'local', worktreeId: homeId })).toBe(
        false
      )
    })

    it('finds the workstream by run and by the orchestrator session, and not once archived', async () => {
      const harness = build()
      const created = await createAcme(harness)
      const hooks = harness.service.workerHooks()

      expect(hooks.workstreamForRun(created.runId)).toEqual({
        workstreamId: created.id,
        workerCap: 4
      })
      expect(
        hooks.workstreamForOrchestratorSession(created.orchestrator.agentSessionId ?? '')
      ).toEqual({ workstreamId: created.id, role: 'orchestrator' })
      expect(hooks.workstreamForRun('run_other')).toBeNull()
      await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [] })
      expect(hooks.workstreamForRun(created.runId)).toBeNull()
    })

    it('gives the shared branch to the first worktree in a repo and -2, -3 after, even when starts overlap', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const hooks = harness.service.workerHooks()
      const repo = { hostId: 'local', repoId: 'web' }

      const [first, second] = await Promise.all([
        hooks.allocateBranch(created.id, repo),
        hooks.allocateBranch(created.id, repo)
      ])
      const otherRepo = await hooks.allocateBranch(created.id, { hostId: 'local', repoId: 'api' })

      expect([first, second]).toEqual([created.branchBase, `${created.branchBase}-2`])
      expect(otherRepo).toBe(created.branchBase)
      expect((await harness.service.allocateBranch(created.id, repo)).suffix).toBe(3)
    })

    it('counts a registered member toward the next allocation without double-counting its reservation', async () => {
      const harness = build()
      const created = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const hooks = harness.service.workerHooks()
      const repo = { hostId: 'local', repoId: 'web' }
      const branch = await hooks.allocateBranch(created.id, repo)
      await hooks.registerOwnedMember(created.id, {
        hostId: 'local',
        workspaceKey: 'worktree:web::/w/web',
        branch
      })

      expect(await hooks.allocateBranch(created.id, repo)).toBe(`${created.branchBase}-2`)
      expect(harness.service.get(created.id).workstream.members[0]).toMatchObject({
        ownership: 'owned',
        branch: created.branchBase,
        repoIdentity: 'repo:web@local'
      })
    })

    it('refuses to register a worktree another workstream holds', async () => {
      const harness = build()
      const first = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const second = await harness.service.create({ name: 'Two', orchestratorAgent: 'claude' })
      const member = {
        hostId: 'local',
        workspaceKey: 'worktree:web::/w/web' as const,
        branch: null
      }
      await harness.service.registerOwnedMember(first.id, member)

      await expect(harness.service.registerOwnedMember(second.id, member)).rejects.toMatchObject({
        reason: 'workspace_in_other_workstream'
      })
    })
  })

  describe('concurrent claims', () => {
    it('lets exactly one of two interleaved attaches of the same workspace win', async () => {
      const harness = build({
        repoIdentity: ({ repoId, hostId }) =>
          new Promise((resolve) => {
            setTimeout(() => resolve(`repo:${repoId}@${hostId}`), 5)
          })
      })
      const first = await harness.service.create({ name: 'One', orchestratorAgent: 'claude' })
      const second = await harness.service.create({ name: 'Two', orchestratorAgent: 'claude' })
      const target = { hostId: 'local', workspaceKey: 'worktree:repo::/w/api' as const }

      const results = await Promise.allSettled([
        harness.service.attachMember(first.id, target),
        harness.service.attachMember(second.id, target)
      ])

      expect(results.map((result) => result.status).toSorted()).toEqual(['fulfilled', 'rejected'])
      const refused = results.find((result) => result.status === 'rejected')
      expect(refused).toMatchObject({ reason: { reason: 'workspace_in_other_workstream' } })
      const holders = [first.id, second.id].filter((id) =>
        harness.service
          .get(id)
          .workstream.members.some((row) => row.workspaceKey === target.workspaceKey)
      )
      expect(holders).toHaveLength(1)
    })
  })

  describe('resolving the caller', () => {
    it('resolves an omitted id from the orchestrator session and takes the actor from it', async () => {
      const harness = build()
      const created = await createAcme(harness)
      const session = created.orchestrator.agentSessionId

      expect(harness.service.resolveId(undefined, { agentSessionId: session })).toBe(created.id)
      expect(harness.service.resolveId('ws_explicit', { agentSessionId: session })).toBe(
        'ws_explicit'
      )
      expect(harness.service.actorFor(created.id, { agentSessionId: session })).toBe('orchestrator')
      expect(harness.service.actorFor(created.id, { agentSessionId: 'claude_other' })).toBe('user')
      expect(harness.service.actorFor(created.id, { agentSessionId: null })).toBe('user')
      expect(() =>
        harness.service.resolveId(undefined, { agentSessionId: 'claude_other' })
      ).toThrowError(/does not orchestrate/)
      expect(() => harness.service.resolveId(undefined, { agentSessionId: null })).toThrowError(
        /does not orchestrate/
      )
    })
  })

  describe('liaison', () => {
    const asOrchestrator = (workstream: Workstream) => ({
      agentSessionId: workstream.orchestrator.agentSessionId
    })
    const asLiaison = (workstream: Workstream) => ({
      agentSessionId: workstream.liaison?.agentSessionId ?? null
    })
    const user = { agentSessionId: null }

    it('knows the liaison session as the liaison, and resolves an omitted id from it', async () => {
      const harness = build()
      const created = await createAcme(harness)

      expect(harness.service.actorFor(created.id, asLiaison(created))).toBe('liaison')
      expect(harness.service.actorFor(created.id, asOrchestrator(created))).toBe('orchestrator')
      expect(harness.service.actorFor(created.id, { agentSessionId: 'claude_other' })).toBe('user')
      expect(harness.service.resolveId(undefined, asLiaison(created))).toBe(created.id)
      expect(harness.service.orchestratedWorkstreamId(asLiaison(created))).toBe(created.id)
    })

    it('resolves both sessions through the hook, and a liaison Run apart from the workstream Run', async () => {
      const harness = build()
      const created = await createAcme(harness)
      const hooks = harness.service.workerHooks()

      expect(hooks.workstreamForOrchestratorSession(created.liaison?.agentSessionId ?? '')).toEqual(
        {
          workstreamId: created.id,
          role: 'liaison'
        }
      )
      expect(hooks.isLiaisonRun?.(created.liaison?.runId ?? '')).toBe(true)
      expect(hooks.isLiaisonRun?.(created.runId)).toBe(false)
      expect(hooks.workstreamForRun(created.liaison?.runId ?? '')).toBeNull()
    })

    it('lets only the orchestrator report, and wakes the running liaison with a fresh subject each time', async () => {
      const harness = build()
      const created = await createAcme(harness)

      for (const caller of [asLiaison(created), user]) {
        await expect(
          harness.service.report(created.id, { text: 'Tests are green' }, caller)
        ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      }
      await harness.service.report(created.id, { text: 'Tests are green' }, asOrchestrator(created))
      await harness.service.report(created.id, { text: 'Tests are green' }, asOrchestrator(created))

      expect(harness.signals.map((entry) => [entry.target, entry.signal.kind])).toEqual([
        ['liaison', 'orchestrator-report'],
        ['liaison', 'orchestrator-report']
      ])
      expect(harness.signals[0].signal.subject).not.toBe(harness.signals[1].signal.subject)
      expect(harness.signals[0].signal.envelope?.body).toBe('Tests are green')
      expect(harness.signals[0].signal.summary).toBe('Orchestrator report')
      expect(harness.milestones).toEqual([])
    })

    it('caps the report body in the envelope', async () => {
      const harness = build()
      const created = await createAcme(harness)

      await harness.service.report(
        created.id,
        { text: 'x'.repeat(LIAISON_ENVELOPE_BODY_MAX + 500) },
        asOrchestrator(created)
      )

      expect(harness.signals[0].signal.envelope?.body).toHaveLength(LIAISON_ENVELOPE_BODY_MAX)
      expect(harness.signals[0].signal.summary.length).toBeLessThan(200)
    })

    it('treats a milestone report as a milestone as well, and wakes the liaison for a plain milestone', async () => {
      const harness = build()
      const created = await createAcme(harness)

      await harness.service.report(
        created.id,
        { text: 'First PR is open', milestone: true },
        asOrchestrator(created)
      )
      await harness.service.milestone(created.id, 'Second PR is open')

      expect(harness.milestones).toEqual(['First PR is open', 'Second PR is open'])
      expect(harness.signals.map((entry) => entry.signal.envelope?.body)).toEqual([
        'First PR is open',
        'Second PR is open'
      ])
      expect(
        harness.service.get(created.id).workstream.activity.map((entry) => entry.summary)
      ).toEqual(expect.arrayContaining(['First PR is open', 'Second PR is open']))
    })

    it('keeps a report in the activity feed when the liaison is not running', async () => {
      const harness = build()
      const created = await createAcme(harness)
      await harness.service.updateLiaison(created.id, { state: 'stopped' })

      await harness.service.report(created.id, { text: 'Halfway there' }, asOrchestrator(created))
      await harness.service.report(
        created.id,
        { text: 'Branch is merged', milestone: true },
        asOrchestrator(created)
      )

      expect(harness.signals).toEqual([])
      expect(harness.milestones).toEqual(['Branch is merged'])
      const summaries = harness.service
        .get(created.id)
        .workstream.activity.filter((entry) => entry.kind === 'milestone')
        .map((entry) => entry.summary)
      expect(summaries).toEqual(['Halfway there', 'Branch is merged'])
    })

    it('lets only the liaison direct the orchestrator, with a high-priority directive', async () => {
      const harness = build()
      const created = await createAcme(harness)

      for (const caller of [asOrchestrator(created), user]) {
        await expect(
          harness.service.directive(created.id, { text: 'Hold the release' }, caller)
        ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      }
      await harness.service.directive(
        created.id,
        { text: 'Hold the release', refs: { todoIds: ['todo1'] } },
        asLiaison(created)
      )

      expect(harness.signals).toHaveLength(1)
      expect(harness.signals[0]).toMatchObject({
        target: 'orchestrator',
        signal: {
          kind: 'liaison-directive',
          by: 'liaison',
          envelope: { body: 'Hold the release', refs: { todoIds: ['todo1'], workerSessionIds: [] } }
        }
      })
      expect(harness.service.get(created.id).workstream.activity.at(-1)).toMatchObject({
        kind: 'milestone',
        summary: 'Liaison directive: Hold the release'
      })
    })

    it('lets only the user turn the liaison on or off, and tells the orchestrator', async () => {
      const harness = build()
      const created = await createAcme(harness)

      for (const caller of [asOrchestrator(created), asLiaison(created)]) {
        await expect(
          harness.service.setLiaisonEnabled(created.id, false, caller)
        ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      }
      expect(harness.service.get(created.id).workstream.settings.liaisonEnabled).toBe(true)

      await expect(
        harness.service.setLiaisonEnabled(created.id, false, { agentSessionId: 'claude_other' })
      ).rejects.toMatchObject({ reason: 'caller_not_allowed', data: { role: 'agent' } })
      expect(harness.service.roleFor(created.id, { agentSessionId: 'claude_other' })).toBe('agent')
      expect(harness.service.roleFor(created.id, user)).toBe('user')
      expect(harness.service.get(created.id).workstream.settings.liaisonEnabled).toBe(true)

      const off = await harness.service.setLiaisonEnabled(created.id, false, user)
      await harness.service.setLiaisonEnabled(created.id, false, user)

      expect(off.settings.liaisonEnabled).toBe(false)
      expect(harness.signals.map((entry) => [entry.target, entry.signal.kind])).toEqual([
        ['orchestrator', 'liaison-changed']
      ])
      expect(off.activity.at(-1)?.kind).toBe('liaison-toggled')
    })

    describe('summary', () => {
      const parts = { whereThingsStand: 'API in review', next: 'Merge the API PR' }

      it('lets only the liaison write, and gives the first version the first-report reason', async () => {
        const harness = build()
        const created = await createAcme(harness)

        for (const caller of [asOrchestrator(created), user, { agentSessionId: 'claude_other' }]) {
          await expect(
            harness.service.summarySet(created.id, { ...parts, reason: 'asked' }, caller)
          ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
        }
        expect(harness.service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])

        const first = await harness.service.summarySet(
          created.id,
          { ...parts, risks: '  Ordering untested  ', reason: 'asked' },
          asLiaison(created)
        )

        expect(first.stored).toBe(true)
        expect(first.workstream.liaisonSummaries).toEqual([
          {
            version: 1,
            ...parts,
            risks: 'Ordering untested',
            reason: 'first-report',
            writtenAt: expect.any(String)
          }
        ])
      })

      it('appends later rewrites with the named reason and skips an identical one', async () => {
        const harness = build()
        const created = await createAcme(harness)
        const liaison = asLiaison(created)
        await harness.service.summarySet(created.id, { ...parts, reason: 'report' }, liaison)

        const identical = await harness.service.summarySet(
          created.id,
          {
            whereThingsStand: ` ${parts.whereThingsStand} `,
            next: parts.next,
            reason: 'milestone'
          },
          liaison
        )
        const changed = await harness.service.summarySet(
          created.id,
          { ...parts, next: 'Open the UI PR', reason: 'milestone' },
          liaison
        )

        expect(identical.stored).toBe(false)
        expect(changed.stored).toBe(true)
        expect(
          changed.workstream.liaisonSummaries?.map((entry) => [entry.version, entry.reason])
        ).toEqual([
          [1, 'first-report'],
          [2, 'milestone']
        ])
      })

      it('writes nothing for an identical rewrite', async () => {
        const harness = build()
        const created = await createAcme(harness)
        await harness.service.summarySet(
          created.id,
          { ...parts, reason: 'report' },
          asLiaison(created)
        )
        const before = harness.service.get(created.id).workstream
        const changes: string[] = []
        harness.service.onChanged((changedId) => changes.push(changedId))

        await harness.service.summarySet(
          created.id,
          { ...parts, reason: 'asked' },
          asLiaison(created)
        )

        expect(changes).toEqual([])
        expect(harness.service.get(created.id).workstream.updatedAt).toBe(before.updatedAt)
      })

      it('stores one version and broadcasts once for concurrent identical rewrites', async () => {
        const harness = build()
        const created = await createAcme(harness)
        const input = { ...parts, reason: 'report' as const }
        const changes: string[] = []
        harness.service.onChanged((changedId) => changes.push(changedId))

        const results = await Promise.all([
          harness.service.summarySet(created.id, input, asLiaison(created)),
          harness.service.summarySet(created.id, input, asLiaison(created))
        ])

        expect(results.map((result) => result.stored)).toEqual([true, false])
        expect(harness.service.get(created.id).workstream.liaisonSummaries).toHaveLength(1)
        expect(changes).toEqual([created.id])
      })

      it('refuses a write queued behind turning the liaison off', async () => {
        const harness = build()
        const created = await createAcme(harness)

        const disabling = harness.service.setLiaisonEnabled(created.id, false, user)
        const writing = harness.service.summarySet(
          created.id,
          { ...parts, reason: 'report' },
          asLiaison(created)
        )

        await disabling
        await expect(writing).rejects.toMatchObject({ reason: 'liaison_not_enabled' })
        expect(harness.service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])
      })

      it('refuses a write queued behind a liaison replacement', async () => {
        const harness = build()
        const created = await createAcme(harness)
        const stale = asLiaison(created)

        const replacing = harness.service.updateLiaison(created.id, {
          agentSessionId: 'claude_replacement'
        })
        const writing = harness.service.summarySet(
          created.id,
          { ...parts, reason: 'report' },
          stale
        )

        await replacing
        await expect(writing).rejects.toMatchObject({ reason: 'caller_not_allowed' })
        expect(harness.service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])
      })

      it('drops the oldest versions beyond the cap and keeps numbering upward', async () => {
        const harness = build()
        const created = await createAcme(harness)
        const total = LIAISON_SUMMARY_VERSION_CAP + 2

        for (let index = 1; index <= total; index += 1) {
          await harness.service.summarySet(
            created.id,
            { whereThingsStand: `State ${index}`, next: 'Next', reason: 'report' },
            asLiaison(created)
          )
        }

        const versions = harness.service.get(created.id).workstream.liaisonSummaries ?? []
        expect(versions).toHaveLength(LIAISON_SUMMARY_VERSION_CAP)
        expect(versions[0]?.version).toBe(3)
        expect(versions.at(-1)?.version).toBe(total)
      })

      it('refuses invalid parts, a disabled liaison and an archived workstream', async () => {
        const harness = build()
        const created = await createAcme(harness)
        const liaison = asLiaison(created)

        for (const invalid of [
          { whereThingsStand: '   ', next: 'Next' },
          { whereThingsStand: 'Stand', next: '' },
          { whereThingsStand: 'x'.repeat(LIAISON_SUMMARY_PART_MAX + 1), next: 'Next' },
          {
            whereThingsStand: 'Stand',
            next: 'Next',
            risks: 'x'.repeat(LIAISON_SUMMARY_PART_MAX + 1)
          }
        ]) {
          await expect(
            harness.service.summarySet(created.id, { ...invalid, reason: 'report' }, liaison)
          ).rejects.toMatchObject({ code: 'invalid_argument', reason: 'summary_invalid' })
        }
        expect(harness.service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])

        await harness.service.setLiaisonEnabled(created.id, false, user)
        await expect(
          harness.service.summarySet(created.id, { ...parts, reason: 'report' }, liaison)
        ).rejects.toMatchObject({ reason: 'liaison_not_enabled' })

        await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [] })
        await expect(
          harness.service.summarySet(created.id, { ...parts, reason: 'report' }, liaison)
        ).rejects.toMatchObject({ reason: 'workstream_archived' })
      })

      it('moves the seen marker forward only, capped at the newest version', async () => {
        const harness = build()
        const created = await createAcme(harness)
        for (const next of ['One', 'Two', 'Three']) {
          await harness.service.summarySet(
            created.id,
            { ...parts, next, reason: 'report' },
            asLiaison(created)
          )
        }
        const seen = async (version: number) =>
          (await harness.service.summaryMarkSeen(created.id, { version })).workstream
            .liaisonSummarySeenVersion

        expect(await seen(2)).toBe(2)
        expect(await seen(1)).toBe(2)
        expect(await seen(0)).toBe(2)
        expect(await seen(99)).toBe(3)
        expect(await seen(2)).toBe(3)
      })

      it('marks nothing seen before a first version exists, and writes nothing when unchanged', async () => {
        const harness = build()
        const created = await createAcme(harness)
        const changes: string[] = []
        harness.service.onChanged((changedId) => changes.push(changedId))

        const result = await harness.service.summaryMarkSeen(created.id, { version: 5 })

        expect(result.workstream.liaisonSummarySeenVersion ?? 0).toBe(0)
        expect(changes).toEqual([])
      })

      it('stamps the last orchestrator report time on every report path', async () => {
        const harness = build()
        const created = await createAcme(harness)
        const stamped = () => harness.service.get(created.id).workstream.lastOrchestratorReportAt
        expect(stamped() ?? null).toBeNull()

        const before = Date.now()
        await harness.service.report(created.id, { text: 'Halfway there' }, asOrchestrator(created))
        const whileRunning = stamped()
        expect(whileRunning).toEqual(expect.any(String))
        expect(Date.parse(whileRunning ?? '')).toBeGreaterThanOrEqual(before)
        expect(
          harness.service
            .get(created.id)
            .workstream.activity.some((entry) => entry.summary === 'Halfway there')
        ).toBe(false)

        await harness.service.updateLiaison(created.id, { state: 'stopped' })
        await new Promise((resolve) => setTimeout(resolve, 5))
        await harness.service.report(created.id, { text: 'Branch is up' }, asOrchestrator(created))
        const whileStopped = stamped()
        expect(Date.parse(whileStopped ?? '')).toBeGreaterThan(Date.parse(whileRunning ?? ''))

        await new Promise((resolve) => setTimeout(resolve, 5))
        await harness.service.report(
          created.id,
          { text: 'Merged', milestone: true },
          asOrchestrator(created)
        )
        const afterMilestoneReport = stamped()
        expect(Date.parse(afterMilestoneReport ?? '')).toBeGreaterThan(
          Date.parse(whileStopped ?? '')
        )

        await new Promise((resolve) => setTimeout(resolve, 5))
        await harness.service.milestone(created.id, 'Shipped')
        expect(Date.parse(stamped() ?? '')).toBeGreaterThan(Date.parse(afterMilestoneReport ?? ''))
      })
    })

    it('refuses a replacement seat for a liaison that was turned off meanwhile', async () => {
      const harness = build()
      const created = await createAcme(harness)
      const seat = harness.service.get(created.id).workstream.liaison
      await harness.service.setLiaisonEnabled(created.id, false, user)

      const updated = await harness.service.updateLiaison(created.id, {
        agentSessionId: 'liaison_replacement',
        state: 'running',
        expect: {
          runId: seat?.runId ?? '',
          agentSessionId: seat?.agentSessionId ?? null,
          enabled: true
        }
      })

      expect(updated.liaison).toMatchObject({
        agentSessionId: seat?.agentSessionId,
        state: 'stopped'
      })
    })
  })

  describe('list', () => {
    it('searches name, ticket, and the text of the docs', async () => {
      const harness = build()
      const created = await createAcme(harness)
      await harness.service.create({ name: 'Webhook retries', orchestratorAgent: 'claude' })
      await harness.service.log(created.id, 'switched to Stripe tax')

      const ids = async (query: string) =>
        (await harness.service.list({ query })).map((row) => row.id)

      expect(await ids('acme-412')).toEqual([created.id])
      expect(await ids('SALES TAX')).toEqual([created.id])
      expect(await ids('stripe tax')).toEqual([created.id])
      expect(await ids('per region')).toEqual([created.id])
      expect(await ids('nothing like this')).toEqual([])
    })
  })
})
