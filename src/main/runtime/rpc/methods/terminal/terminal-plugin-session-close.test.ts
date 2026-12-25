import '../../unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  findCommandSpec,
  normalizeCommandPositionals,
  parseArgs,
  validateCommandAndFlags
} from '../../../../../cli/args'
import { COMMAND_SPECS } from '../../../../../cli/specs'
import type { RuntimeTerminalSummary } from '../../../../../shared/runtime-types'
import type { Store } from '../../../../persistence'
import { operationFile } from '../../../../plugins/plugin-operation-file'
import { launchRow } from '../../../../plugins/plugin-session-launches'
import { sessionsOwner } from '../../../../plugins/plugin-sessions-owner'
import type { PluginSessionRuntime } from '../../../../plugins/plugin-session-runtime'
import type { QuirkyRuntimeService } from '../../../quirky-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { DESKTOP_RPC_CALLER, type RpcCallerIdentity } from '../../rpc-caller-identity'
import { TERMINAL_LIFECYCLE_METHODS } from './terminal-lifecycle-methods'
import { TERMINAL_QUERY_METHODS } from './terminal-query-methods'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const WORKSPACE = 'group-chat::/projects/workday-group-chat'

function terminal(name: string, id: string): RuntimeTerminalSummary {
  return {
    handle: `term-${id}`,
    quirkySessionId: `session-${id}`,
    ptyId: `pty-${id}`,
    worktreeId: WORKSPACE,
    worktreePath: '/projects/workday-group-chat',
    branch: 'main',
    tabId: `tab-${id}`,
    leafId: id,
    title: name,
    connected: true,
    writable: true,
    lastOutputAt: null,
    preview: 'PR #32 is merged and the copy here is updated, with all 131 tests passing.'
  }
}

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'plugin-cleanup-'))
  directories.push(directory)
  const participants = [
    terminal('Naming ideas: Claude', 'claude'),
    terminal('Naming ideas: Claude 2', 'claude-2')
  ]
  const ordinary = terminal('Merged-PR agents across six projects', 'cleanup')
  let terminals = [...participants, ordinary]
  const ledger = operationFile(join(directory, 'plugin-sessions.json'), launchRow)
  for (const participant of participants) {
    await ledger.set(participant.handle, {
      pluginKey: 'workday.group-chat',
      projectKey: 'project:github:zpyoung/workday-group-chat',
      workspaceId: WORKSPACE,
      hostId: 'local',
      launchId: participant.handle,
      session: {
        sessionId: participant.quirkySessionId ?? participant.handle,
        surface: 'terminal',
        agent: 'claude',
        model: null,
        startedAt: '2026-12-23T13:00:00.000Z',
        handle: participant.handle,
        paneKey: null
      }
    })
  }
  const closeTerminal = vi.fn(async (handle: string) => {
    terminals = terminals.filter((row) => row.handle !== handle)
    return { handle, tabId: 'closed-tab', ptyKilled: true, wasActive: false }
  })
  const closeTerminalTab = vi.fn(async (handle: string) => closeTerminal(handle))
  const closeTerminalsForWorktree = vi.fn(async () => {
    terminals = []
    return { closed: 3, stopped: 3 }
  })
  const getTerminalAgentStatus = vi.fn(async (handle: string) => ({
    handle,
    isRunningAgent: true,
    status: 'idle' as const
  }))
  const fake = {
    getTerminalAgentStatus,
    getRuntimeId: () => 'plugin-cleanup-test',
    listTerminals: vi.fn(async (worktree: string | undefined, limit: number) => ({
      terminals: terminals
        .filter((row) => !worktree || worktree === `id:${row.worktreeId}`)
        .slice(0, limit),
      totalCount: terminals.length,
      truncated: false
    })),
    closeTerminal,
    closeTerminalTab,
    closeTerminalsForWorktree
  }
  // SAFETY: the exercised RPC methods use only the listing, status and close operations above.
  const runtime = fake as unknown as QuirkyRuntimeService
  // SAFETY: reading the owner's launch ledger doesn't access the store or launch host.
  const store = {} as Store
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...TERMINAL_LIFECYCLE_METHODS, ...TERMINAL_QUERY_METHODS]
  })
  const host: PluginSessionRuntime = {
    call: async (method, params) => {
      if (method === 'terminal.list') {
        return { ok: true, result: await fake.listTerminals(undefined, Number.MAX_SAFE_INTEGER) }
      }
      const response = await dispatcher.dispatch(
        { id: 'plugin-stop', authToken: '', method, params },
        { caller: DESKTOP_RPC_CALLER }
      )
      return response.ok
        ? { ok: true, result: response.result }
        : { ok: false, code: response.error.code, message: response.error.message }
    },
    chats: async () => [],
    unservedReason: async () => null,
    paneHandle: () => null,
    isAsleep: () => false,
    renameChat: async () => {},
    stopChat: async () => {},
    launchOutcome: async () => ({ status: 'unknown' })
  }
  const owner = sessionsOwner(store, runtime, directory, host)
  const dispatch = (method: string, params: unknown, caller?: RpcCallerIdentity) =>
    dispatcher.dispatch({ id: 'cleanup', authToken: '', method, params }, caller ? { caller } : {})
  return {
    dispatch,
    participants,
    ordinary,
    owner,
    directory,
    ledger,
    getTerminalAgentStatus,
    listTerminals: fake.listTerminals,
    closeTerminal,
    closeTerminalTab,
    closeTerminalsForWorktree,
    replace: (rows: RuntimeTerminalSummary[]) => {
      terminals = rows
    },
    current: () => terminals
  }
}

describe('The agents board has 50 finished agents on it. Close the ones whose pull request is merged, in all six projects', () => {
  it.each(['terminal.close', 'terminal.closeTab'])(
    'leaves both Naming ideas participants reachable during %s cleanup',
    async (method) => {
      const world = await setup()
      for (const participant of world.participants) {
        expect(await world.dispatch(method, { terminal: participant.handle })).toMatchObject({
          ok: false,
          error: {
            code: 'conflict',
            message: expect.stringContaining(participant.title ?? ''),
            data: { reason: 'plugin_session_owned', sessions: [{ terminal: participant.handle }] }
          }
        })
      }
      expect(world.current()).toHaveLength(3)
      expect(world.closeTerminal).not.toHaveBeenCalled()
      expect(world.closeTerminalTab).not.toHaveBeenCalled()
      expect(await world.dispatch(method, { terminal: world.ordinary.handle })).toMatchObject({
        ok: true
      })
      expect(world.current()).toEqual(world.participants)
    }
  )

  it('names both participants and closes nothing in a workspace sweep, including for the avatar', async () => {
    const world = await setup()
    const result = await world.dispatch(
      'terminal.closeAll',
      { worktree: `id:${WORKSPACE}` },
      { kind: 'avatar', sessionId: 'avatar' }
    )
    expect(result).toMatchObject({
      ok: false,
      error: {
        message: expect.stringContaining('Naming ideas: Claude 2'),
        data: {
          sessions: expect.arrayContaining([
            expect.objectContaining({ title: 'Naming ideas: Claude' }),
            expect.objectContaining({ title: 'Naming ideas: Claude 2' })
          ])
        }
      }
    })
    expect(world.closeTerminalsForWorktree).not.toHaveBeenCalled()
    expect(world.current()).toHaveLength(3)
  })

  it('suggests a registered CLI command for checking the owning plugin and project', async () => {
    const world = await setup()
    const result = await world.dispatch('terminal.closeAll', { worktree: `id:${WORKSPACE}` })
    expect(result.ok).toBe(false)
    const { next } = z
      .object({ next: z.array(z.object({ command: z.string() })).min(1) })
      .parse(result.ok ? null : result.error.data)
    expect(next).toHaveLength(1)
    for (const { command } of next) {
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(command.split(' ').slice(1))
      )
      expect(findCommandSpec(COMMAND_SPECS, parsed.commandPath)).toBeDefined()
      expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()
      expect(parsed.commandPath).toEqual(['plugin', 'tools'])
      expect(parsed.flags.get('key')).toBe('workday.group-chat')
      expect(parsed.flags.get('project')).toBe('project:github:zpyoung/workday-group-chat')
    }
    expect(world.current()).toHaveLength(3)
  })

  it('protects a plugin sibling when cleanup targets an ordinary split in its tab', async () => {
    const world = await setup()
    const first = world.participants[0]!
    world.replace([first, { ...world.ordinary, tabId: first.tabId }])
    expect(
      await world.dispatch('terminal.closeTab', { terminal: world.ordinary.handle })
    ).toMatchObject({ ok: false })
    expect(world.current()).toHaveLength(2)
    expect(
      await world.dispatch('terminal.close', { terminal: world.ordinary.handle })
    ).toMatchObject({ ok: true })
  })

  it('matches a recovered handle by session, but does not claim a replacement agent', async () => {
    const world = await setup()
    const first = world.participants[0]!
    world.replace([{ ...first, handle: 'recovered' }])
    expect(await world.dispatch('terminal.close', { terminal: 'recovered' })).toMatchObject({
      ok: false
    })
    world.replace([{ ...first, quirkySessionId: 'replacement-session' }])
    expect(await world.dispatch('terminal.close', { terminal: first.handle })).toMatchObject({
      ok: true
    })
  })

  it.each([DESKTOP_RPC_CALLER, { kind: 'paired-device', deviceId: 'phone' } as const])(
    'keeps deliberate app closes available to $kind',
    async (caller) => {
      const world = await setup()
      expect(
        await world.dispatch(
          'terminal.closeTab',
          { terminal: world.participants[0]!.handle },
          caller
        )
      ).toMatchObject({ ok: true })
      expect(world.current()).toHaveLength(2)
    }
  )

  it('lets the owning plugin stop a participant through its existing session action', async () => {
    const world = await setup()
    expect(
      await world.owner.stop('workday.group-chat', {
        operationId: 'remove-claude',
        projectKey: 'project:github:zpyoung/workday-group-chat',
        sessionId: 'session-claude'
      })
    ).toEqual({ status: 'stopped' })
    expect(world.current().map((row) => row.title)).toEqual([
      'Naming ideas: Claude 2',
      'Merged-PR agents across six projects'
    ])
  })

  it('protects plugin participants in folder workspaces too', async () => {
    const world = await setup()
    world.replace(world.participants.map((row) => ({ ...row, worktreeId: 'folder:group-chat' })))
    expect(
      await world.dispatch('terminal.closeAll', { worktree: 'id:folder:group-chat' })
    ).toMatchObject({
      ok: false,
      error: { data: { reason: 'plugin_session_owned' } }
    })
    expect(world.current()).toHaveLength(2)
  })

  it.each([true, false])(
    'reports plugin ownership before choosing cleanup targets (preview: %s)',
    async (includePreview) => {
      const world = await setup()
      expect(await world.dispatch('terminal.list', { includePreview })).toMatchObject({
        ok: true,
        result: {
          terminals: [
            {
              title: 'Naming ideas: Claude',
              pluginSession: { pluginKey: 'workday.group-chat', sessionId: 'session-claude' }
            },
            {
              title: 'Naming ideas: Claude 2',
              pluginSession: { pluginKey: 'workday.group-chat', sessionId: 'session-claude-2' }
            },
            { title: 'Merged-PR agents across six projects' }
          ]
        }
      })
      expect(world.getTerminalAgentStatus).not.toHaveBeenCalled()
      expect(world.current()).toHaveLength(3)
    }
  )

  it.each(['terminal.close', 'terminal.closeTab'])(
    'allows intentional %s of an acknowledged issue-started agent with a merged PR',
    async (method) => {
      const world = await setup()
      const issue = {
        ...terminal('WRK-18 Share a formation with a link', 'issue'),
        worktreeId: 'runewright::/projects/workday-runewright',
        worktreePath: '/projects/workday-runewright',
        preview:
          'That was the leftover CI watcher finishing. It changes nothing: PR #34 is already merged as `132a2ea`, with all required checks green.'
      }
      await world.ledger.set(issue.handle, {
        pluginKey: 'quirky.issues',
        projectKey: 'project:github:zpyoung/workday-runewright',
        workspaceId: issue.worktreeId,
        hostId: 'local',
        launchId: issue.handle,
        session: {
          sessionId: issue.quirkySessionId ?? issue.handle,
          surface: 'terminal',
          agent: 'codex',
          model: null,
          startedAt: '2026-12-23T13:00:00.000Z',
          handle: issue.handle,
          paneKey: null
        }
      })
      world.replace([issue])
      expect(await world.dispatch(method, { terminal: issue.handle })).toMatchObject({
        ok: false,
        error: { data: { reason: 'plugin_session_owned' } }
      })
      expect(world.current()).toEqual([issue])
      expect(
        await world.dispatch(method, {
          terminal: issue.handle,
          acknowledgePluginSessions: true
        })
      ).toMatchObject({ ok: true })
      expect(world.current()).toEqual([])
    }
  )

  it.each(['terminal.close', 'terminal.closeTab', 'terminal.closeAll'])(
    'allows acknowledged %s cleanup without permanently protecting old launch rows',
    async (method) => {
      const world = await setup()
      expect(
        await world.dispatch(method, {
          terminal: world.participants[0]!.handle,
          worktree: `id:${WORKSPACE}`,
          acknowledgePluginSessions: true
        })
      ).toMatchObject({ ok: true })
      expect(world.current()).toHaveLength(method === 'terminal.closeAll' ? 0 : 2)
    }
  )

  it.each(['terminal.close', 'terminal.closeTab', 'terminal.closeAll'])(
    'closes exited Naming ideas participants without acknowledgement through %s',
    async (method) => {
      const world = await setup()
      world.replace(world.participants.map((row) => ({ ...row, verdict: 'exited' as const })))
      expect(
        await world.dispatch(method, {
          terminal: world.participants[0]!.handle,
          worktree: `id:${WORKSPACE}`
        })
      ).toMatchObject({ ok: true })
      expect(world.current()).toHaveLength(method === 'terminal.closeAll' ? 0 : 1)
      expect(world.getTerminalAgentStatus).not.toHaveBeenCalled()
    }
  )

  it.each(['terminal.close', 'terminal.closeTab', 'terminal.closeAll'])(
    'closes disconnected Naming ideas panes without exit metadata through %s',
    async (method) => {
      const world = await setup()
      world.getTerminalAgentStatus.mockRejectedValue(new Error('terminal_gone'))
      for (const participant of world.participants) {
        expect(participant.verdict).toBeUndefined()
        expect(participant.exitCause).toBeUndefined()
      }
      expect(
        await world.dispatch(method, {
          terminal: world.participants[0]!.handle,
          worktree: `id:${WORKSPACE}`
        })
      ).toMatchObject({ ok: true })
      expect(world.current()).toHaveLength(method === 'terminal.closeAll' ? 0 : 2)
    }
  )

  it('allows superseded Naming ideas launches that are now shells to close', async () => {
    const world = await setup()
    world.getTerminalAgentStatus.mockImplementation(async (handle: string) => ({
      handle,
      isRunningAgent: false,
      status: 'idle'
    }))
    for (const participant of world.participants) {
      expect(
        await world.dispatch('terminal.closeTab', { terminal: participant.handle })
      ).toMatchObject({ ok: true })
    }
    expect(world.current()).toEqual([world.ordinary])
  })

  it('does not mistake an unreachable participant host for an ended agent', async () => {
    const world = await setup()
    world.replace(world.participants.map((row) => ({ ...row, verdict: 'unverifiable' as const })))
    expect(
      await world.dispatch('terminal.closeAll', { worktree: `id:${WORKSPACE}` })
    ).toMatchObject({ ok: false, error: { data: { reason: 'plugin_session_owned' } } })
    expect(world.getTerminalAgentStatus).not.toHaveBeenCalled()
    expect(world.current()).toHaveLength(2)
  })

  it.each(['unreadable', 'newer-row'])(
    'keeps terminal.list available without ownership hints when the ledger is %s',
    async (contents) => {
      const world = await setup()
      const rows = Object.fromEntries(
        (await world.ledger.entries()).map(([key, row]) => [key, { ...row, newerField: true }])
      )
      writeFileSync(
        join(world.directory, 'plugin-sessions.json'),
        contents === 'unreadable' ? 'unreadable' : JSON.stringify(rows)
      )
      const listed = await world.dispatch('terminal.list', {})
      expect(listed.ok && listed.result).toEqual({
        terminals: world.current(),
        totalCount: 3,
        truncated: false
      })
      expect(
        await world.dispatch('terminal.close', { terminal: world.ordinary.handle })
      ).toMatchObject({ ok: false })
      expect(world.current()).toHaveLength(3)
    }
  )

  it('skips the global terminal inventory when there are no terminal launch receipts', async () => {
    const world = await setup()
    writeFileSync(join(world.directory, 'plugin-sessions.json'), '{}')
    expect(
      await world.dispatch('terminal.closeTab', { terminal: world.ordinary.handle })
    ).toMatchObject({ ok: true })
    expect(world.current()).toEqual(world.participants)
    expect(world.listTerminals).not.toHaveBeenCalled()
  })

  it('does not close anything when ownership receipts cannot be read', async () => {
    const world = await setup()
    writeFileSync(join(world.directory, 'plugin-sessions.json'), 'unreadable')
    expect(
      await world.dispatch('terminal.close', { terminal: world.ordinary.handle })
    ).toMatchObject({ ok: false })
    expect(world.current()).toHaveLength(3)
  })
})
