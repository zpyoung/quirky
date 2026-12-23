import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '../../shared/runtime-worktree-contracts'
import { withAvatarAgentList } from './avatar-agent-list'
import {
  BILLING_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  createGateHarness
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'

const NOW = 1_760_000_000_000
const Result = z.object({
  counts: z.object({
    working: z.number(),
    blocked: z.number(),
    waiting: z.number(),
    done: z.number(),
    unconfirmed: z.number()
  }),
  totalCount: z.number(),
  agents: z.array(
    z.looseObject({ paneKey: z.string(), state: z.string(), worktreeId: z.string() })
  ),
  nextOffset: z.number().nullable(),
  coverage: z.looseObject({ sourceTruncated: z.boolean().nullable(), hostScope: z.unknown() })
})

function agent(
  index: number,
  overrides: Partial<RuntimeWorktreeAgentRow> = {}
): RuntimeWorktreeAgentRow {
  const states = ['working', 'blocked', 'waiting', 'done'] as const
  return {
    paneKey: `pane-${String(index).padStart(3, '0')}`,
    parentPaneKey: null,
    state: states[index % states.length] ?? 'working',
    agentType: 'claude',
    prompt: 'Build the api client. '.repeat(500),
    taskTitle: 'API client',
    displayName: null,
    lastAssistantMessage: 'A long tool response. '.repeat(500),
    toolName: 'Read',
    toolInput: 'large output'.repeat(1000),
    interrupted: false,
    stateStartedAt: NOW,
    updatedAt: NOW,
    ...overrides
  }
}

function workspace(index: number, agents = [agent(index)]): RuntimeWorktreePsSummary {
  return {
    worktreeId: `repo::/work/${index}`,
    repoId: 'repo',
    repo: 'Runewright',
    path: `/work/${index}`,
    branch: `api-${index}`,
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: true,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: `API client ${index}`,
    workspaceStatus: 'in-progress',
    sortOrder: index,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: 'waiting on review (old note)',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 1,
    hasAttachedPty: true,
    lastOutputAt: NOW,
    preview: 'terminal output'.repeat(1000),
    status: 'working',
    agents
  }
}

function harnessFor(worktrees: RuntimeWorktreePsSummary[], host = AVATAR_LOCAL_HOST_ID) {
  const harness = createGateHarness()
  harness.gate.deps.rpc = withAvatarAgentList(harness.rpc)
  harness.rpc.on(host, 'terminal.list', () => ({ terminals: [], totalCount: 0, truncated: false }))
  harness.rpc.on(host, 'worktree.ps', () => ({
    worktrees,
    totalCount: worktrees.length,
    truncated: false,
    hostScope: { hostIds: ['local'], omittedHostIds: [] }
  }))
  return harness
}

describe('agent.list through the avatar RPC boundary', () => {
  it('counts all 137 workspaces without flooding the model or presenting old notes as status', async () => {
    const worktrees = Array.from({ length: 137 }, (_, index) => workspace(index))
    const harness = harnessFor(worktrees)
    const output = await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: {} })
    const result = Result.parse(output.result)

    expect(result.counts).toEqual({
      working: 35,
      blocked: 34,
      waiting: 34,
      done: 34,
      unconfirmed: 0
    })
    expect(result.totalCount).toBe(137)
    expect(result.agents).toHaveLength(20)
    expect(result.nextOffset).toBe(20)
    expect(result.coverage).toMatchObject({
      worktreesScanned: 137,
      totalWorktrees: 137,
      sourceTruncated: false
    })
    const text = JSON.stringify(output)
    expect(text.length).toBeLessThan(24_000)
    expect(text).not.toContain('waiting on review')
    expect(text).not.toContain('toolInput')
    expect(text).not.toContain('terminal output')
    expect(harness.rpc.calls).toEqual([
      {
        hostId: AVATAR_LOCAL_HOST_ID,
        method: 'worktree.ps',
        params: { limit: 1000, supportsChatProviderIdentity: true }
      },
      {
        hostId: AVATAR_LOCAL_HOST_ID,
        method: 'terminal.list',
        params: { limit: 1000, includePreview: false, includeVisualLayouts: false }
      }
    ])
  })

  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'keeps a done terminal agent addressable on %s without a launch session id',
    async (host) => {
      const handle = 'term_issue_codex'
      const harness = harnessFor(
        [
          workspace(0, [
            agent(0, {
              agentType: 'codex',
              state: 'done',
              terminalHandle: handle,
              lastAssistantMessage: 'Should the share link include the map? A or B?'
            })
          ])
        ],
        host
      )
      const result = Result.parse(
        (await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', host, args: {} })).result
      )

      expect(result.counts).toMatchObject({ done: 1 })
      expect(result.agents[0]).toMatchObject({
        host,
        state: 'done',
        terminalHandle: handle,
        target: { kind: 'terminal', handle },
        lastAssistantMessage: 'Should the share link include the map? A or B?'
      })
      harness.stores.database.close()
    }
  )

  it('does not invent terminal targets for unconfirmed, unaddressed or chat rows', async () => {
    const harness = harnessFor([
      workspace(0, [
        agent(0),
        agent(1, { terminalHandle: '' }),
        agent(2, { terminalHandle: 'term_restored', restoredUnconfirmed: true }),
        agent(3, { terminalHandle: 'term_chat', chatProvider: true }),
        agent(4, { terminalHandle: 'term_legacy_chat', agentType: 'chat' })
      ])
    ])
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
      terminals: ['term_restored', 'term_chat', 'term_legacy_chat'].map((handle) => ({
        handle,
        worktreeId: 'repo::/work/0',
        tabId: 'tab',
        leafId: handle,
        connected: true,
        title: null
      }))
    }))
    const result = Result.parse(
      (await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: {} })).result
    )

    expect(result.agents).toHaveLength(5)
    for (const row of result.agents) {
      expect(row).not.toHaveProperty('target')
    }
    expect(result.counts.unconfirmed).toBe(1)
    harness.stores.database.close()
  })

  it('pages agents even when they all belong to one folder workspace', async () => {
    const row = {
      ...workspace(
        0,
        Array.from({ length: 55 }, (_, i) => agent(i))
      ),
      workspaceKind: 'folder-workspace' as const
    }
    const harness = harnessFor([row])
    const panes: string[] = []
    let offset: number | null = 0
    while (offset !== null) {
      const output = await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: { offset } })
      const result = Result.parse(output.result)
      panes.push(...result.agents.map((entry) => entry.paneKey))
      offset = result.nextOffset
    }
    expect(panes).toEqual(
      Array.from({ length: 55 }, (_, i) => `pane-${String(i).padStart(3, '0')}`)
    )
  })

  it('resolves worktree selectors on the requested paired host before filtering', async () => {
    const selected = { ...workspace(0), worktreeId: BILLING_WORKTREE }
    const harness = harnessFor([selected, workspace(1)], REMOTE_HOST)
    const output = await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.list',
      host: REMOTE_HOST,
      args: { worktree: 'billing main' }
    })
    expect(Result.parse(output.result).agents.map((entry) => entry.worktreeId)).toEqual([
      BILLING_WORKTREE
    ])
    expect(harness.rpc.calls.every((call) => call.hostId === REMOTE_HOST)).toBe(true)
    expect(harness.rpc.calls[0]?.method).toBe('worktree.show')
  })

  it('does not skip agents when activity reorders the source between pages', async () => {
    const worktrees = Array.from({ length: 30 }, (_, index) => workspace(index))
    const harness = harnessFor(worktrees)
    const first = Result.parse(
      (
        await harness.gate.invoke(SESSION_ID, {
          verb: 'agent.list',
          args: { limit: 20 }
        })
      ).result
    )
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
      worktrees: worktrees.toReversed(),
      totalCount: 30,
      truncated: false
    }))
    const second = Result.parse(
      (
        await harness.gate.invoke(SESSION_ID, {
          verb: 'agent.list',
          args: { offset: first.nextOffset, limit: 20 }
        })
      ).result
    )
    const panes = [...first.agents, ...second.agents].map((row) => row.paneKey)
    expect(new Set(panes).size).toBe(30)
    expect(second.nextOffset).toBeNull()
  })

  it('keeps a host-qualified selector distinct from a same-id workspace on another execution host', async () => {
    const local = { ...workspace(0), worktreeId: BILLING_WORKTREE, hostId: 'local' as const }
    const remote = { ...workspace(1), worktreeId: BILLING_WORKTREE, hostId: 'ssh:build' as const }
    const harness = harnessFor([local, remote])
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', () => ({
      worktree: { id: BILLING_WORKTREE, hostId: 'ssh:build' }
    }))
    const result = Result.parse(
      (
        await harness.gate.invoke(SESSION_ID, {
          verb: 'agent.list',
          args: { worktree: 'ssh:build billing main' }
        })
      ).result
    )
    expect(result.agents).toHaveLength(1)
    expect(result.agents[0]).toMatchObject({ executionHostId: 'ssh:build', state: 'blocked' })
    expect(result.counts).toMatchObject({ working: 0, blocked: 1 })
  })

  it('keeps unconfirmed rows and failed or cancelled turn outcomes distinct from successful work', async () => {
    const harness = harnessFor([
      workspace(0, [
        agent(0, { restoredUnconfirmed: true }),
        agent(1, {
          state: 'done',
          mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW }
        }),
        agent(2, { state: 'done', interrupted: true }),
        agent(3)
      ])
    ])
    const output = await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: {} })
    const result = Result.parse(output.result)
    expect(result.counts).toMatchObject({ working: 0, done: 3, unconfirmed: 1 })
    expect(result.agents[0]?.state).toBe('unconfirmed')
    expect(result.agents[1]).toMatchObject({ mainAgent: { outcome: 'failure' } })
    expect(result.agents[2]).toMatchObject({ interrupted: true })
    expect(result.agents[3]).not.toHaveProperty('mainAgent')
  })

  it('reports a truncated scan and preserves older hosts unknown coverage', async () => {
    const harness = harnessFor([workspace(0)])
    for (const source of [
      {
        worktrees: [workspace(0)],
        totalCount: 1500,
        truncated: true,
        hostScope: { hostIds: ['local'], omittedHostIds: [REMOTE_HOST] }
      },
      { worktrees: [workspace(0)] }
    ]) {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => source)
      const output = await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: {} })
      expect(Result.parse(output.result).coverage).toMatchObject({
        sourceTruncated: source.truncated ?? null,
        hostScope: source.hostScope ?? null,
        totalWorktrees: source.totalCount ?? null
      })
    }
  })

  it('filters states after counting and does not invent a match beyond a partial scan', async () => {
    const harness = harnessFor([workspace(0), workspace(1)])
    const output = await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.list',
      args: { state: 'blocked' }
    })
    expect(Result.parse(output.result)).toMatchObject({
      totalCount: 1,
      counts: { working: 1, blocked: 1 }
    })
    expect(Result.parse(output.result).agents.map((row) => row.state)).toEqual(['blocked'])
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
      worktrees: [],
      totalCount: 1500,
      truncated: true
    }))
    const partial = await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.list',
      args: { worktree: 'billing main' }
    })
    expect(Result.parse(partial.result).coverage).toMatchObject({
      selectedWorktreeListed: false,
      sourceTruncated: true
    })
  })

  it('merges workstream terminals into counts, state filters and stable pages without duplicate panes', async () => {
    const existing = agent(0, { terminalHandle: 'term-existing' })
    const harness = harnessFor([workspace(0, [existing, agent(1)])])
    const folder = 'quirky.workstreams:folder:digest'
    const terminal = (index: number) => ({
      handle: `term-${index}`,
      worktreeId: folder,
      tabId: `tab-${index}`,
      leafId: `leaf-${index}`,
      agentIdentity: 'claude',
      connected: true,
      title: 'Digest workstream '.repeat(100)
    })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
      terminals: [
        { ...terminal(100), handle: 'term-existing' },
        { ...terminal(101), recordedPaneKey: 'pane-001' },
        ...Array.from({ length: 25 }, (_, index) => terminal(index)),
        { ...terminal(102), agentIdentity: undefined },
        { ...terminal(103), connected: false },
        { ...terminal(104), exitCause: { kind: 'exited' } }
      ],
      totalCount: 30,
      truncated: true,
      hostScope: { hostIds: ['local'], omittedHostIds: ['ssh:offline'] }
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.agentStatus', () => ({
      agentStatus: { isRunningAgent: true, status: 'idle' }
    }))
    const first = Result.parse(
      (
        await harness.gate.invoke(SESSION_ID, {
          verb: 'agent.list',
          args: { state: 'done', limit: 20 }
        })
      ).result
    )
    const second = Result.parse(
      (
        await harness.gate.invoke(SESSION_ID, {
          verb: 'agent.list',
          args: { state: 'done', offset: first.nextOffset }
        })
      ).result
    )
    expect(first).toMatchObject({ totalCount: 25, counts: { working: 1, blocked: 1, done: 25 } })
    expect(first.coverage).toMatchObject({
      terminals: {
        available: true,
        sourceTruncated: true,
        hostScope: { omittedHostIds: ['ssh:offline'] }
      }
    })
    expect(first.agents).toHaveLength(20)
    expect(second.agents).toHaveLength(5)
    expect(second.nextOffset).toBeNull()
    expect(new Set([...first.agents, ...second.agents].map((row) => row.paneKey)).size).toBe(25)
    expect(first.agents[0]).toMatchObject({
      worktreeId: folder,
      target: { kind: 'terminal', handle: expect.stringMatching(/^term-/) }
    })
    expect(JSON.stringify(first.agents).length).toBeLessThan(12_000)
    expect(harness.rpc.calls.filter((call) => call.method === 'terminal.agentStatus')).toHaveLength(
      50
    )
    const all = Result.parse(
      (await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: { limit: 50 } })).result
    )
    expect(all.totalCount).toBe(27)
    expect(all.agents.find((row) => row.paneKey === existing.paneKey)).toMatchObject({
      terminalHandle: 'term-existing',
      target: { kind: 'terminal', handle: 'term-existing' }
    })
    expect(all.agents.find((row) => row.paneKey === 'pane-001')).toMatchObject({
      state: 'blocked',
      target: { kind: 'terminal', handle: 'term-101' },
      prompt: expect.stringContaining('Build the api client.')
    })
  })

  it('filters supplemental terminals by both workspace and execution host', async () => {
    const harness = harnessFor([])
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', () => ({
      worktree: { id: 'plugin-folder', hostId: 'ssh:build' }
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
      terminals: [
        { handle: 'local', executionHostId: 'local', worktreeId: 'plugin-folder' },
        { handle: 'remote', executionHostId: 'ssh:build', worktreeId: 'plugin-folder' },
        { handle: 'other', executionHostId: 'ssh:build', worktreeId: 'other-folder' }
      ].map((row) => ({
        ...row,
        tabId: 'tab',
        leafId: row.handle,
        connected: true,
        agentIdentity: 'claude',
        title: null
      }))
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.agentStatus', () => ({
      agentStatus: { isRunningAgent: true, status: 'permission' }
    }))
    const result = Result.parse(
      (
        await harness.gate.invoke(SESSION_ID, {
          verb: 'agent.list',
          args: { worktree: 'ssh:build plugin-folder', state: 'blocked' }
        })
      ).result
    )
    expect(result).toMatchObject({ totalCount: 1, counts: { blocked: 1 } })
    expect(result.agents).toEqual([
      expect.objectContaining({
        executionHostId: 'ssh:build',
        target: { kind: 'terminal', handle: 'remote' }
      })
    ])
  })

  it('keeps matched unreachable agents unconfirmed and never attaches an exited replacement to a pane', async () => {
    const harness = harnessFor([
      workspace(0, [agent(0, { terminalHandle: 'term-live' }), agent(1)])
    ])
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
      terminals: [
        { handle: 'term-live', verdict: 'unverifiable' },
        { handle: 'term-replacement', verdict: 'exited', recordedPaneKey: 'pane-001' }
      ].map((row) => ({
        ...row,
        worktreeId: 'repo::/work/0',
        tabId: 'tab',
        leafId: 'leaf',
        connected: true,
        agentIdentity: 'claude',
        title: null
      }))
    }))
    const result = Result.parse(
      (await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: {} })).result
    )
    expect(result.counts).toMatchObject({ working: 0, unconfirmed: 1, blocked: 1 })
    expect(result.agents[0]).toMatchObject({
      state: 'unconfirmed',
      verdict: 'unverifiable',
      target: { kind: 'terminal', handle: 'term-live' }
    })
    expect(result.agents[1]).not.toHaveProperty('target')
    expect(result.agents[1]).not.toHaveProperty('terminalHandle')
  })

  it('does not treat a connected but unreachable terminal as completed work', async () => {
    const harness = harnessFor([])
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
      terminals: [
        { handle: 'term-unreachable', verdict: 'unverifiable' },
        { handle: 'term-exited', verdict: 'exited' }
      ].map((row) => ({
        ...row,
        worktreeId: 'plugin-folder',
        tabId: 'pty:old',
        leafId: 'pty:old',
        connected: true,
        agentIdentity: 'claude',
        title: 'Digest',
        executionHostId: 'ssh:offline'
      }))
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.agentStatus', () => ({
      agentStatus: { isRunningAgent: true, status: 'idle' }
    }))
    const result = Result.parse(
      (await harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: {} })).result
    )
    expect(result).toMatchObject({ totalCount: 1, counts: { done: 0, unconfirmed: 1 } })
    expect(result.agents[0]).toMatchObject({
      state: 'unconfirmed',
      verdict: 'unverifiable',
      target: { kind: 'terminal', handle: 'term-unreachable' }
    })
    expect(harness.rpc.calls.some((call) => call.method === 'terminal.agentStatus')).toBe(false)
  })

  it('keeps missing terminal state unconfirmed and reports when an older host cannot list terminals', async () => {
    const harness = harnessFor([], REMOTE_HOST)
    harness.rpc.on(REMOTE_HOST, 'terminal.list', () => ({
      terminals: [
        {
          handle: 'term-workstream',
          worktreeId: 'plugin-folder',
          tabId: 'tab',
          leafId: 'leaf',
          connected: true,
          agentIdentity: 'claude',
          title: null
        }
      ]
    }))
    harness.rpc.on(REMOTE_HOST, 'terminal.agentStatus', () => {
      throw new Error('offline')
    })
    const result = Result.parse(
      (
        await harness.gate.invoke(SESSION_ID, {
          verb: 'agent.list',
          host: REMOTE_HOST,
          args: {}
        })
      ).result
    )
    expect(result).toMatchObject({ counts: { unconfirmed: 1 }, totalCount: 1 })
    expect(result.agents[0]).toMatchObject({
      host: REMOTE_HOST,
      state: 'unconfirmed',
      target: { kind: 'terminal', handle: 'term-workstream' }
    })
    expect(result.coverage).toMatchObject({
      terminals: { available: true, unavailableStatuses: 1, sourceTruncated: null }
    })
    harness.rpc.on(REMOTE_HOST, 'terminal.list', () => {
      throw new AvatarRpcCallError('method_not_found', 'old host')
    })
    expect(
      Result.parse(
        (
          await harness.gate.invoke(SESSION_ID, {
            verb: 'agent.list',
            host: REMOTE_HOST,
            args: {}
          })
        ).result
      ).coverage
    ).toMatchObject({ terminals: { available: false } })
  })

  it('leaves internal worktree reads unchanged and propagates host errors', async () => {
    const harness = harnessFor([workspace(0)])
    const raw = await harness.gate.deps.rpc.call(AVATAR_LOCAL_HOST_ID, 'worktree.ps', {})
    expect(raw).toMatchObject({ worktrees: [{ comment: 'waiting on review (old note)' }] })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => {
      throw new AvatarRpcCallError('host_unreachable', 'Host offline')
    })
    await expect(
      harness.gate.invoke(SESSION_ID, { verb: 'agent.list', args: {} })
    ).rejects.toMatchObject({ code: 'host_unreachable' })
  })
})
