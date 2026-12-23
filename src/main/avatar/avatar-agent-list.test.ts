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
