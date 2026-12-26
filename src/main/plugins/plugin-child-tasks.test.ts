import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  sessionChildRecordResult,
  sessionChildrenReadResult,
  type SessionChildEvent
} from '../../shared/plugins/session-children'
import { parsePaneKey } from '../../shared/stable-pane-id'
import SqliteDatabase from '../sqlite/sync-database'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import {
  dispatchGenericHostContractMethod,
  workspaceSourceOwners
} from './plugin-host-contract-dispatch'
import { PluginOwnerApprovalBroker } from './plugin-owner-approvals'
import type { PluginSessionEvidence } from './plugin-session-evidence'
import type {
  PluginChatSession,
  PluginLaunchOutcome,
  PluginSessionRuntime
} from './plugin-session-runtime'
import { sessionsOwner } from './plugin-sessions-owner'
import { authorizeSource } from './plugin-source-identity'
import { workflowIdentity } from './plugin-workflow-identity'
import { PluginWorkflowStore } from './plugin-workflow-store'

const PROJECT = 'project:a'
const OTHER_PROJECT = 'project:b'
const WORKTREE = 'repo-a::/work/a'
const OTHER_WORKTREE = 'repo-a::/work/b'
const RUN = 'run-1'
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'

function plugin(id: string, keepsChildren = true): ValidDiscoveredPlugin {
  const pluginKey = `lab.${id}`
  const authorized = authorizeSource(
    {
      pluginKey,
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id,
        name: id,
        version: '1.0.0',
        engines: { quirky: '>=1.0.0' },
        main: 'worker.mjs',
        requires: {
          commands: 1,
          invocation: 1,
          projects: 1,
          sessions: 1,
          executionLeases: 1,
          'sessions.chats': 1,
          ...(keepsChildren ? { 'sessions.children': 1 } : {})
        },
        capabilities: [
          { kind: 'projects:read' },
          { kind: 'sessions:manage' },
          { kind: 'executionLeases:own' }
        ],
        contributes: { commands: [{ id: 'run', title: 'Run' }] }
      }),
      rootDir: '/tmp/lab',
      generation: 'gen-1',
      contentHash: null,
      consentFingerprint: '',
      isDev: false
    },
    'installed',
    { projectId: PROJECT, projectGrants: { [pluginKey]: [PROJECT, OTHER_PROJECT] } }
  )
  if ('error' in authorized) {
    throw new Error(authorized.error)
  }
  return authorized
}

const catalog = async () => ({
  projects: [{ id: 'a', displayName: 'a', sourceRepoIds: ['repo-a'] }],
  groups: [],
  folders: [],
  worktrees: [WORKTREE, OTHER_WORKTREE].map((id) => ({ id, repoId: 'repo-a', projectId: 'a' })),
  repos: [{ id: 'repo-a', projectGroupId: null }]
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner reads only these store members on the paths under test.
const settings = {
  getSettings: () => ({ disabledTuiAgents: [] }),
  getFolderWorkspaces: () => [],
  getAllWorktreeMeta: () => ({})
} as never
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the injected runtime and evidence replace every use.
const runtime = {} as never

type Chat = PluginChatSession & {
  observed: boolean
  delegated: ReturnType<PluginSessionEvidence['chatDelegated']>
}

/** The agents and the launch ledger, which outlive a host. */
class Agents implements PluginSessionRuntime, PluginSessionEvidence {
  readonly chatsById = new Map<string, Chat>()
  readonly terminals = new Map<string, Record<string, unknown>>()
  readonly stopped: string[] = []
  readonly refusesToStop = new Set<string>()
  readonly unprovenExits = new Set<string>()
  readonly exitedTerminals = new Set<string>()
  losesReply = false
  asleep = false
  launchSettled: PluginLaunchOutcome = { status: 'unknown' }
  private readonly ledger = new Map<string, string>()

  call: PluginSessionRuntime['call'] = async (method, params) => {
    if (method === 'terminal.list') {
      return { ok: true, result: { terminals: [...this.terminals.values()] } }
    }
    if (method === 'terminal.agentStatus') {
      return { ok: true, result: { agentStatus: { isRunningAgent: true, status: 'working' } } }
    }
    if (method === 'terminal.close') {
      return this.closePane(String(Object(params).terminal))
    }
    if (method !== 'agent.launchReplay') {
      return { ok: false, code: 'unexpected', message: method }
    }
    const { operationId, surface } = Object(params)
    const known = this.ledger.get(operationId)
    const sessionId = known ?? `agent-${this.ledger.size + 1}`
    this.ledger.set(operationId, sessionId)
    if (!known && surface === 'terminal') {
      this.terminals.set(sessionId, {
        handle: sessionId,
        worktreeId: WORKTREE,
        worktreePath: '/work/a',
        title: null,
        writable: true
      })
    } else if (!known) {
      this.chatsById.set(sessionId, {
        sessionId,
        workspaceId: WORKTREE,
        agent: 'claude',
        name: null,
        open: true,
        running: false,
        state: 'active',
        observed: true,
        delegated: []
      })
    }
    if (this.losesReply) {
      this.losesReply = false
      return { ok: false, code: 'agent_session_operation_unknown', message: 'No reply.' }
    }
    const outcome =
      surface === 'terminal'
        ? { kind: 'terminal', handle: sessionId, paneKey: PANE }
        : { kind: 'structured', sessionId, handle: sessionId }
    return {
      ok: true,
      result: {
        outcome,
        worktreeId: WORKTREE,
        receipt: {
          mode: surface ?? 'structured',
          preferred: 'structured',
          reason: 'requested',
          detail: '.'
        }
      }
    }
  }
  /** The process of a sleeping agent is gone already, so closing its pane kills nothing. */
  private closePane(handle: string): Awaited<ReturnType<PluginSessionRuntime['call']>> {
    if (this.refusesToStop.has(handle)) {
      return { ok: false, code: 'terminal_tab_pinned', message: 'Its tab is pinned.' }
    }
    const ptyKilled = !this.asleep
    this.terminals.delete(handle)
    this.exitedTerminals.add(handle)
    this.asleep = false
    return { ok: true, result: { close: { ptyKilled } } }
  }
  chats = async () => [...this.chatsById.values()]
  unservedReason = async () => null
  paneHandle = () => null
  isAsleep = () => this.asleep
  launchOutcome = async () => this.launchSettled
  renameChat = async () => {}
  stopChat = async (sessionId: string) => {
    this.stopped.push(sessionId)
    if (this.refusesToStop.has(sessionId)) {
      throw new Error('Still attached.')
    }
    Object.assign(this.chat(sessionId), { open: false, running: false })
  }
  chat(sessionId: string): Chat {
    const chat = this.chatsById.get(sessionId)
    if (!chat) {
      throw new Error(`No chat ${sessionId}`)
    }
    return chat
  }
  chatObserved = (sessionId: string) => this.chat(sessionId).observed
  chatExited = (sessionId: string) =>
    !this.chat(sessionId).open && !this.unprovenExits.has(sessionId)
  chatDelegated = (sessionId: string) => this.chat(sessionId).delegated
  terminalExited = (handle: string) => this.exitedTerminals.has(handle)
  terminalDelegated = () => []
}

let directory = ''
let agents: Agents
let close = () => {}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-child-tasks-'))
  agents = new Agents()
})
afterEach(() => {
  close()
  rmSync(directory, { recursive: true, force: true })
})

/** A host process. Starting another is the restart: only the profile and the agents stay. */
function startHost() {
  close()
  const saved = new PluginWorkflowStore(directory)
  close = () => saved.close()
  const sessions = sessionsOwner(settings, runtime, directory, agents, agents)
  const leases = new PluginExecutionLeaseRegistry()
  const approvals = new PluginOwnerApprovalBroker()
  return (who = plugin('flows')) => {
    const identity = workflowIdentity(who, PROJECT, 'gen-1')
    const call = async (method: string, input: Record<string, unknown>) =>
      dispatchGenericHostContractMethod(
        who,
        method,
        { projectKey: PROJECT, ...input },
        {
          catalog,
          sessions,
          leases,
          approvals,
          ...workspaceSourceOwners(undefined),
          hasChildWork: () => true,
          callStore: async (name, data) => saved.run(identity, name, data)
        },
        () => {}
      )
    const record = async (event: SessionChildEvent, rootId = RUN) =>
      sessionChildRecordResult.parse(await call('sessions.recordChild', { rootId, event }))
    const read = async (rootId = RUN) => {
      const { children } = sessionChildrenReadResult.parse(
        await call('sessions.readChildren', { rootId })
      )
      if (!children) {
        throw new Error(`Run ${rootId} was never opened`)
      }
      return children
    }
    const launch = (childId: string, overrides = {}) =>
      call('sessions.launch', {
        operationId: `${childId}:1`,
        workspaceId: WORKTREE,
        agent: 'claude',
        ...overrides
      })
    const start = async (childId: string, overrides = {}, launchOverrides = {}) => {
      await record(attach(childId, overrides))
      await record({ type: 'dispatch', generation: 1, childId, attempt: 1 })
      return launch(childId, launchOverrides)
    }
    const acquire = (leaseId: string, workspaceId = WORKTREE, overrides = {}) =>
      call('executionLeases.acquire', {
        operationId: `acquire-${leaseId}`,
        leaseId,
        allowedWorkspaceIds: [workspaceId],
        maxConcurrentWorkers: 4,
        ttlMs: 60_000,
        allowExpansion: false,
        ...overrides
      })
    const release = (leaseId: string) => call('executionLeases.release', { leaseId })
    return { call, record, read, launch, start, acquire, release }
  }
}

const REQUIRED = { blocksCompletion: true, cancelWithParent: true, sharesBudget: false }
const OBSERVER = { blocksCompletion: false, cancelWithParent: false, sharesBudget: false }
const open: SessionChildEvent = { type: 'open', generation: 1, policy: 'all-settled' }
const cancel: SessionChildEvent = { type: 'cancel', generation: 1 }

function attach(id: string, overrides = {}): SessionChildEvent {
  return {
    type: 'attach',
    generation: 1,
    child: {
      id,
      parentId: RUN,
      workspaceId: WORKTREE,
      writes: false,
      leaseId: null,
      relation: REQUIRED,
      ...overrides
    },
    attempt: 1,
    opId: `${id}:1`
  }
}

function refused(reason: string) {
  return { outcome: { ok: false, reason } }
}

function blocker(childId: string, reason: string) {
  return { childId, attempt: 1, reason }
}

describe('sessions.children@1', () => {
  it('counts a child as busy while it waits for permission or its own build runs', async () => {
    const run = startHost()()
    await run.record(open)
    await run.start('review')
    const chat = agents.chat('agent-1')
    chat.state = 'waiting'
    await run.record({ type: 'end', childId: 'review', attempt: 1, outcome: 'succeeded' })
    expect((await run.read()).completion.blockers).toEqual([blocker('review', 'waiting')])

    chat.state = 'idle'
    chat.delegated = [{ id: 'build', kind: 'command', state: 'working' }]
    expect((await run.read()).completion.blockers).toEqual([blocker('review', 'delegated-work')])
    chat.observed = false
    expect((await run.read()).completion.blockers).toEqual([blocker('review', 'delegated-work')])

    chat.observed = true
    chat.delegated = [{ id: 'tail', kind: 'monitor', state: 'monitoring' }]
    expect((await run.read()).completion).toMatchObject({ status: 'complete', result: 'succeeded' })
  })

  it('stops children before their parents and keeps the workspace until each stop is proven', async () => {
    const run = startHost()()
    await run.acquire('lease-1')
    await run.record(open)
    await run.start('writer', { writes: true, leaseId: 'lease-1' }, { leaseId: 'lease-1' })
    await run.start('review', { parentId: 'writer' })
    agents.refusesToStop.add('agent-1')

    const first = await run.record(cancel)
    expect(agents.stopped).toEqual(['agent-2', 'agent-1'])
    expect(first.children).toMatchObject({
      completion: { status: 'settling', blockers: [blocker('writer', 'not-stopped')] },
      pendingStops: [blocker('writer', 'not-stopped')],
      heldWorkspaces: [{ workspaceId: `worktree:${WORKTREE}`, childId: 'writer' }]
    })
    expect(await run.release('lease-1')).toEqual({ released: false })
    expect(await run.launch('writer', { leaseId: 'lease-1' })).toMatchObject({
      status: 'refused',
      code: 'scope_denied'
    })

    agents.refusesToStop.clear()
    agents.unprovenExits.add('agent-1')
    const unproven = await run.record(cancel)
    expect(unproven.children?.pendingStops).toEqual([blocker('writer', 'not-stopped')])
    expect(await run.release('lease-1')).toEqual({ released: false })

    agents.unprovenExits.clear()
    const second = await run.record(cancel)
    expect(agents.stopped).toEqual(['agent-2', 'agent-1', 'agent-1'])
    expect(second.children?.completion).toMatchObject({ status: 'complete', result: 'cancelled' })
    expect(await run.release('lease-1')).toEqual({ released: true })
  })

  it('keeps a required child it can no longer see, and gives the observer beside it nothing', async () => {
    const before = startHost()()
    await before.record(open)
    await before.start('writer', { writes: true })
    await before.start('watch', { relation: OBSERVER })
    await before.read()
    agents.chat('agent-1').observed = false

    const run = startHost()()
    await run.record({ type: 'resume', generation: 2 })
    expect((await run.read()).completion).toMatchObject({
      status: 'waiting',
      result: null,
      blockers: [blocker('writer', 'unverifiable')]
    })
    const resumed = { type: 'cancel', generation: 2 } as const
    expect(await run.record(cancel)).toMatchObject(refused('stale-generation'))
    for (const event of [
      { ...resumed, by: 'watch' },
      { ...resumed, by: 'watch', childId: 'writer' }
    ]) {
      expect(await run.record(event)).toMatchObject(refused('cancel-denied'))
    }
    expect(
      await run.record({
        type: 'usage',
        childId: 'watch',
        attempt: 1,
        cumulativeMicros: 5,
        quality: 'reported',
        final: true
      })
    ).toMatchObject(refused('spend-denied'))

    const { children } = await run.record(resumed)
    expect(agents.stopped).toEqual(['agent-1'])
    expect(children?.completion).toMatchObject({ status: 'complete', result: 'cancelled' })
    expect(agents.chat('agent-2').open).toBe(true)
  })

  it('finds the session behind a launch whose reply was lost, and never takes it for unsent', async () => {
    const before = startHost()()
    await before.record(open)
    agents.losesReply = true
    await expect(before.start('writer', { writes: true })).rejects.toThrow('outcome unknown')

    const run = startHost()()
    expect((await run.read()).completion.blockers).toEqual([blocker('writer', 'unverifiable')])
    const claim = { type: 'end', childId: 'writer', attempt: 1, outcome: 'failed' } as const
    expect(await run.record({ ...claim, proof: 'not-sent' })).toMatchObject(
      refused('already-dispatched')
    )
    expect(await run.record({ ...claim, proof: 'exited' })).toMatchObject(refused('proof-denied'))

    await run.launch('writer')
    expect(agents.chatsById.size).toBe(1)
    expect((await run.read()).children).toMatchObject([{ state: 'working', sessionId: 'agent-1' }])
  })

  it('sees and stops a child whose launch reply was lost, once the ledger says it started', async () => {
    const before = startHost()()
    await before.record(open)
    agents.losesReply = true
    await expect(before.start('writer', { writes: true })).rejects.toThrow('outcome unknown')

    const run = startHost()()
    agents.launchSettled = {
      status: 'started',
      launch: {
        outcome: { kind: 'structured', sessionId: 'agent-1', handle: 'agent-1' },
        worktreeId: WORKTREE,
        receipt: {
          mode: 'structured',
          preferred: 'structured',
          reason: 'requested',
          detail: '.'
        }
      },
      recordedAt: 0
    }
    expect((await run.read()).children).toMatchObject([{ state: 'working', sessionId: 'agent-1' }])

    const { children } = await run.record(cancel)
    expect(agents.stopped).toEqual(['agent-1'])
    expect(children?.completion).toMatchObject({ status: 'complete', result: 'cancelled' })
  })

  it('takes a child for starting when its launch settles while it is looked up', async () => {
    const run = startHost()()
    await run.record(open)
    await run.record(attach('writer'))
    await run.record({ type: 'dispatch', generation: 1, childId: 'writer', attempt: 1 })
    const sent = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    const answer = agents.call
    agents.call = async (...args) => {
      sent.resolve()
      await reply.promise
      return answer(...args)
    }
    const launch = run.launch('writer')
    await sent.promise
    agents.launchOutcome = async () => {
      reply.resolve()
      await launch
      return { status: 'unknown' }
    }

    expect((await run.read()).children).toMatchObject([{ state: 'dispatched' }])
    expect((await run.read()).children).toMatchObject([{ state: 'working', sessionId: 'agent-1' }])
  })

  it('takes a child for unsent once the ledger says its lost launch failed', async () => {
    const before = startHost()()
    await before.record(open)
    agents.losesReply = true
    await expect(before.start('writer', { writes: true })).rejects.toThrow('outcome unknown')

    agents.launchSettled = { status: 'failed' }
    const { outcome } = await startHost()().record({
      type: 'end',
      childId: 'writer',
      attempt: 1,
      outcome: 'failed',
      proof: 'not-sent'
    })
    expect(outcome).toMatchObject({ ok: true })
  })

  it('keeps the single writer claimed through observer loss, owner wait, a refused stop and a restart until exit is proven', async () => {
    const before = startHost()()
    await before.acquire('lease-1')
    await before.record(open)
    await before.start('writer', { writes: true, leaseId: 'lease-1' }, { leaseId: 'lease-1' })
    await before.start('watch', { relation: OBSERVER })
    const chat = agents.chat('agent-1')
    chat.state = 'waiting'
    expect((await before.read()).completion.blockers).toEqual([blocker('writer', 'waiting')])
    chat.observed = false
    expect((await before.read()).completion.blockers).toEqual([blocker('writer', 'unverifiable')])
    agents.refusesToStop.add('agent-1')
    const stopped = await before.record(cancel)
    expect(stopped.children?.pendingStops).toEqual([blocker('writer', 'not-stopped')])
    expect(stopped.children?.heldWorkspaces).toEqual([
      { workspaceId: `worktree:${WORKTREE}`, childId: 'writer', attempt: 1 }
    ])

    const host = startHost()
    const run = host()
    const other = host(plugin('other', false))
    await run.record({ type: 'resume', generation: 2 })
    const held = await run.read()
    expect(held.completion).toMatchObject({
      status: 'settling',
      blockers: [blocker('writer', 'not-stopped')]
    })
    expect(held.heldWorkspaces).toEqual([
      { workspaceId: `worktree:${WORKTREE}`, childId: 'writer', attempt: 1 }
    ])
    const writerView = held.children.find((child) => child.id === 'writer')
    expect(writerView?.endedAt).toBeNull()
    expect(writerView?.proof).toBeNull()
    expect(writerView?.outcome).toBeNull()
    expect(await other.acquire('lease-2')).toMatchObject({
      status: 'refused',
      code: 'workspace_claimed'
    })
    expect(await run.release('lease-1')).toEqual({ released: false })
    expect(
      await run.record({
        type: 'end',
        childId: 'writer',
        attempt: 1,
        outcome: 'succeeded',
        proof: 'exited'
      })
    ).toMatchObject(refused('proof-denied'))
    expect(await run.launch('writer', { leaseId: 'lease-1' })).toMatchObject({
      status: 'refused',
      code: 'scope_denied'
    })
    expect(agents.chatsById.size).toBe(2)
    expect(agents.chat('agent-2').open).toBe(true)
    expect(agents.stopped).not.toContain('agent-2')

    agents.refusesToStop.clear()
    const done = await run.record({ type: 'cancel', generation: 2 })
    expect(done.children?.completion).toMatchObject({ status: 'complete', result: 'cancelled' })
    expect(done.children?.heldWorkspaces).toEqual([])
    const proven = done.children?.children.find((child) => child.id === 'writer')
    expect(proven?.proof).toBe('exited')
    expect(proven?.endedAt).not.toBeNull()
    expect(done.children?.children.find((child) => child.id === 'watch')?.endedAt).toBeNull()
    expect(await other.acquire('lease-2')).toMatchObject({ status: 'acquired' })
  })

  it('hands a workspace to another lease only after the lost one has no writer left', async () => {
    const before = startHost()()
    await before.acquire('lease-1')
    await before.record(open)
    await before.start('writer', { writes: true, leaseId: 'lease-1' }, { leaseId: 'lease-1' })

    const host = startHost()
    const run = host()
    const other = host(plugin('other', false))
    expect(await run.record(attach('more', { leaseId: 'lease-1' }))).toMatchObject(
      refused('lease-denied')
    )
    const claimed = { status: 'refused', code: 'workspace_claimed' }
    expect(await other.acquire('lease-2')).toMatchObject(claimed)
    const sameName = { projectKey: OTHER_PROJECT }
    expect(await run.acquire('lease-1', WORKTREE, sameName)).toMatchObject(claimed)
    expect(await other.acquire('lease-3', OTHER_WORKTREE)).toMatchObject({ status: 'acquired' })

    agents.chat('agent-1').open = false
    expect(await other.acquire('lease-2')).toMatchObject({ status: 'acquired' })
    expect((await run.read()).completion.blockers).toEqual([blocker('writer', 'outcome-unknown')])
  })

  it('reserves no workspace for a writer that a lease it does not name already holds', async () => {
    const host = startHost()
    const run = host()
    const other = host(plugin('other', false))
    const renew = () =>
      other.call('executionLeases.update', {
        leaseId: 'lease-2',
        allowedWorkspaceIds: [`worktree:${WORKTREE}`],
        maxConcurrentWorkers: 4,
        ttlMs: 60_000
      })
    await other.acquire('lease-2', `worktree:${WORKTREE}`)
    await run.acquire('lease-1', OTHER_WORKTREE)
    await run.record(open)

    const unleased = await run.record(attach('writer', { writes: true }))
    expect(await renew()).toMatchObject({ status: 'updated' })
    expect(unleased).toMatchObject(refused('workspace-busy'))
    const ownWorkspace = { writes: true, workspaceId: OTHER_WORKTREE }
    expect(await run.record(attach('writer', ownWorkspace))).toMatchObject(
      refused('workspace-busy')
    )
    expect(await run.record(attach('reader'))).toMatchObject({ outcome: { ok: true } })
    expect(
      await run.record(attach('writer', { ...ownWorkspace, leaseId: 'lease-1' }))
    ).toMatchObject({ outcome: { ok: true } })

    await other.release('lease-2')
    const later = attach('later', { writes: true })
    expect(await run.record(later)).toMatchObject({ outcome: { ok: true } })
  })

  it('gives a worker slot back whether its child exits or is stopped before anyone looks', async () => {
    const run = startHost()()
    await run.acquire('lease-1', WORKTREE, { maxConcurrentWorkers: 1 })
    await run.record(open)
    const leased = { leaseId: 'lease-1' }
    await run.start('first', leased, leased)
    expect(await run.record(attach('second', leased))).toMatchObject(refused('worker-cap-reached'))
    agents.chat('agent-1').open = false
    await run.read()

    expect(await run.start('second', leased, leased)).toMatchObject({ status: 'started' })
    await run.record({ ...cancel, childId: 'second' })
    expect(await run.start('third', leased, leased)).toMatchObject({ status: 'started' })
  })

  it.each(['sessions.launch', 'sessions.startChat'])(
    '%s starts only the attempt that was dispatched, where it was reserved',
    async (method) => {
      const run = startHost()()
      const launch = (workspaceId = WORKTREE) =>
        run.call(method, { operationId: 'writer:1', workspaceId, agent: 'claude', prompt: 'Go' })
      await run.record(open)
      await run.record(attach('writer', { writes: true }))
      const denied = { status: 'refused', code: 'scope_denied' }
      expect(await launch()).toMatchObject(denied)
      await run.record({ type: 'dispatch', generation: 1, childId: 'writer', attempt: 1 })
      expect(await launch(OTHER_WORKTREE)).toMatchObject(denied)
      await run.record(cancel)
      expect(await launch()).toMatchObject(denied)
      expect(agents.chatsById.size).toBe(0)
    }
  )

  it('takes a chat whose tab was closed as ended, though its host still holds it', async () => {
    const run = startHost()()
    await run.record(open)
    await run.start('review')
    Object.assign(agents.chat('agent-1'), { open: false, running: true })
    expect((await run.read()).completion.blockers).toEqual([blocker('review', 'outcome-unknown')])
  })

  it('waits for a chat that never had a tab until its agent has gone', async () => {
    const first = startHost()()
    await first.record(open)
    await first.start('review')
    const file = join(directory, 'plugin-sessions.json')
    writeFileSync(file, readFileSync(file, 'utf8').replace('"launchId":"', '"launchId":"chat-'))
    const run = startHost()()
    const chat = agents.chat('agent-1')
    chat.open = false
    chat.running = true
    expect((await run.read()).children).toMatchObject([{ state: 'working' }])

    await run.record({ ...cancel, childId: 'review' })
    expect(agents.stopped).toEqual(['agent-1'])
  })

  it('keeps one writer per workspace across runs, and no run inside itself', async () => {
    const run = startHost()()
    await run.record(open)
    await run.record(open, 'run-2')
    await run.record(attach('writer', { writes: true, workspaceId: WORKTREE }))
    const second = attach('second', {
      parentId: 'run-2',
      writes: true,
      workspaceId: `worktree:${WORKTREE}`
    })
    expect(await run.record(second, 'run-2')).toMatchObject(refused('workspace-busy'))
    expect(await run.record(attach('run-2'))).toMatchObject(refused('cycle'))
    expect(await run.record(open, 'writer')).toMatchObject(refused('cycle'))
  })

  it('waits for a result when a terminal exits unexplained, and for its host when it is gone', async () => {
    const run = startHost()()
    await run.record(open)
    await run.start('writer', { writes: true }, { interactive: true })
    const terminal = agents.terminals.get('agent-1')
    agents.terminals.set('agent-1', { ...terminal, verdict: 'unverifiable' })
    expect((await run.read()).completion.blockers).toEqual([blocker('writer', 'unverifiable')])
    agents.terminals.delete('agent-1')
    expect((await run.read()).completion.blockers).toEqual([blocker('writer', 'unverifiable')])

    agents.terminals.set('agent-1', { ...terminal, exitCause: { kind: 'unknown' } })
    const exited = await run.read()
    expect(exited.completion.blockers).toEqual([blocker('writer', 'outcome-unknown')])
    expect(exited.heldWorkspaces).toEqual([])
    await run.record({ type: 'end', childId: 'writer', attempt: 1, outcome: 'failed' })
    expect((await run.read()).completion).toMatchObject({ status: 'complete', result: 'failed' })
  })

  it('keeps the workspace of an agent that sleeps until a cancel has closed its pane', async () => {
    const run = startHost()()
    await run.record(open)
    await run.start('writer', { writes: true }, { interactive: true })
    const slept = { ...agents.terminals.get('agent-1'), exitCause: { kind: 'unknown' } }
    agents.terminals.set('agent-1', slept)
    agents.asleep = true
    const heldWorkspaces = [{ workspaceId: `worktree:${WORKTREE}`, childId: 'writer' }]
    expect(await run.read()).toMatchObject({
      completion: { blockers: [blocker('writer', 'unverifiable')] },
      heldWorkspaces
    })

    const stillPending = { pendingStops: [blocker('writer', 'not-stopped')], heldWorkspaces }
    agents.refusesToStop.add('agent-1')
    expect((await run.record(cancel)).children).toMatchObject(stillPending)
    agents.terminals.delete('agent-1')
    agents.exitedTerminals.add('agent-1')
    expect((await run.record(cancel)).children).toMatchObject(stillPending)

    agents.terminals.set('agent-1', slept)
    agents.refusesToStop.clear()
    expect((await run.record(cancel)).children).toMatchObject({
      completion: { status: 'complete', result: 'cancelled' },
      heldWorkspaces: []
    })
  })

  it('cancels an agent that slept through a restart by closing the pane under its new handle', async () => {
    const run = startHost()()
    await run.record(open)
    await run.start('writer', { writes: true }, { interactive: true })
    const reopened = {
      ...agents.terminals.get('agent-1'),
      handle: 'agent-1-reopened',
      tabId: 'tab-1',
      leafId: parsePaneKey(PANE)?.leafId,
      ptyId: null
    }
    agents.terminals.clear()
    agents.terminals.set('agent-1-reopened', reopened)
    agents.asleep = true
    expect((await startHost()().record(cancel)).children).toMatchObject({
      completion: { status: 'complete', result: 'cancelled' },
      heldWorkspaces: []
    })
    expect(agents.terminals.size).toBe(0)
  })

  it('refuses a saved run whose budget has another version, and leaves it as it was', async () => {
    const run = startHost()()
    await run.record(open)
    const file = new SqliteDatabase(join(directory, 'plugins-data', 'workflows.sqlite'))
    onTestFinished(() => file.close())
    file.exec("UPDATE child_trees SET tree=json_set(tree,'$.budget.version',2)")
    const saved = file.prepare('SELECT tree FROM child_trees').get()
    await expect(run.read()).rejects.toThrow('unsupported_schema')
    await expect(run.record(cancel)).rejects.toThrow('unsupported_schema')
    expect(file.prepare('SELECT tree FROM child_trees').get()).toEqual(saved)
  })

  it('leaves a plugin that did not ask for it as it was', async () => {
    const run = startHost()(plugin('plain', false))
    await expect(run.record(open)).rejects.toThrow('unsupported_contract')
    expect(await run.launch('any')).toMatchObject({ status: 'started' })
  })
})
