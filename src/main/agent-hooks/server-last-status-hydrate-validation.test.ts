import { existsSync, statSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from './server'
import { makePaneKey } from '../../shared/stable-pane-id'
import {
  buildBody,
  postHookEvent,
  recentTs,
  PANE,
  GOOD_PANE,
  OLD_PANE,
  FRESH_PANE,
  TAB_A_PANE,
  LEAF_2,
  LEAF_5
} from './server.test-fixtures'
import { restartableHookServers } from './hook-server-restart-fixture'
import { inferInterrupt, postHook, relayStatus, statusRow as row } from './hook-status-row-fixture'

afterEach(() => {
  vi.restoreAllMocks()
})

const hooks = restartableHookServers('quirky-laststatus-')

const claude = (state: 'working' | 'done', prompt: string) => ({
  state,
  prompt,
  agentType: 'claude' as const
})

/** A recent persisted row for tab-1. */
function recentEntry(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    receivedAt: recentTs(),
    stateStartedAt: recentTs(-1000),
    ...fields
  }
}

function replayedTo(server: AgentHookServer) {
  const listener = vi.fn()
  server.setListener(listener)
  return listener
}

const silencedWarnings = () => vi.spyOn(console, 'warn').mockImplementation(() => {})

describe('hydrating last-status.json', () => {
  it('hydrates last-status.json into the cache before listener registration', async () => {
    // Pre-populate the file directly to simulate a prior session.
    const times = { receivedAt: recentTs(), stateStartedAt: recentTs(-1000) }
    hooks.writeLastStatus({
      [PANE]: recentEntry({ ...times, payload: claude('done', 'survived restart') })
    })
    const server = await hooks.start()

    const listener = replayedTo(server)
    const identity = { paneKey: PANE, tabId: 'tab-1', worktreeId: 'wt-1', ...times }
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        ...identity,
        payload: expect.objectContaining(claude('done', 'survived restart'))
      })
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ ...identity, ...claude('done', 'survived restart') })
    ])
  })

  it('treats a corrupt file as empty hydration without throwing', async () => {
    hooks.writeLastStatusText('not-json{{')
    const warnSpy = silencedWarnings()
    const server = await hooks.start()

    expect(replayedTo(server)).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalled()
  })

  it('drops hydrated metadata-only entries without a resumable Pi session', async () => {
    hooks.writeLastStatus({
      [PANE]: recentEntry({
        providerSessionOnly: true,
        providerSession: { key: 'session_id', id: 'pi-session-without-file' },
        payload: { state: 'done', prompt: '', agentType: 'pi' }
      })
    })
    const warnSpy = silencedWarnings()
    const server = await hooks.start()

    expect(server.getStatusSnapshot()).toEqual([])
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('last-status hydrate dropped 1 entries')
    )
  })

  it('rejects a stale version mismatch on hydrate', async () => {
    hooks.writeLastStatus({ [PANE]: recentEntry({ payload: claude('done', 'old version') }) }, 1)
    const warnSpy = silencedWarnings()
    const server = await hooks.start()

    expect(replayedTo(server)).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('version mismatch'))
  })

  it('drops entries with malformed paneKeys but keeps valid ones', async () => {
    hooks.writeLastStatus({
      // Missing colon — drop.
      'no-colon': recentEntry({ paneKey: 'no-colon', payload: claude('done', 'bad') }),
      // Embedded paneKey mismatch — drop.
      [PANE]: recentEntry({
        paneKey: makePaneKey('tab-x', LEAF_2),
        tabId: undefined,
        payload: claude('done', 'mismatch')
      }),
      [GOOD_PANE]: recentEntry({
        paneKey: GOOD_PANE,
        tabId: 'tab-good',
        payload: claude('done', 'survived')
      })
    })
    const server = await hooks.start()

    const listener = replayedTo(server)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: GOOD_PANE,
        payload: expect.objectContaining({ prompt: 'survived' })
      })
    )
  })

  it('drops hydrate entries older than the TTL cutoff', async () => {
    const eightDaysAgoMs = Date.now() - 8 * 24 * 60 * 60 * 1000
    hooks.writeLastStatus({
      [OLD_PANE]: recentEntry({
        paneKey: OLD_PANE,
        tabId: 'tab-old',
        receivedAt: eightDaysAgoMs,
        stateStartedAt: eightDaysAgoMs - 1000,
        payload: claude('done', 'old')
      }),
      [FRESH_PANE]: recentEntry({
        paneKey: FRESH_PANE,
        tabId: 'tab-fresh',
        payload: claude('done', 'fresh')
      })
    })
    const server = await hooks.start()

    expect(server.getStatusSnapshot().map((e) => e.paneKey)).toEqual([FRESH_PANE])
  })

  it('hydrates registered legacy numeric pane keys as stable pane status entries', async () => {
    hooks.writeLastStatus({
      'tab-1:0': recentEntry({
        paneKey: 'tab-1:0',
        connectionId: null,
        payload: claude('working', 'legacy cached')
      })
    })
    const server = new AgentHookServer()
    server.registerPaneKeyAlias('tab-1:0', PANE)
    await hooks.start(server)

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        ...claude('working', 'legacy cached')
      })
    ])
  })

  it('clears hydrated stable statuses when their persisted legacy alias PTY is cleared', async () => {
    hooks.writeLastStatus({
      'tab-1:0': recentEntry({
        paneKey: 'tab-1:0',
        connectionId: null,
        payload: claude('working', 'legacy cached')
      })
    })
    const server = new AgentHookServer()
    const statusListener = vi.fn()
    server.registerPaneKeyAlias('tab-1:0', PANE, 'pty-1')
    server.subscribeStatusChanges(statusListener)
    await hooks.start(server)
    expect(server.getStatusSnapshot()).toHaveLength(1)

    server.clearPaneKeyAliasesForPty('pty-1')

    expect(server.getStatusSnapshot()).toEqual([])
    expect(statusListener).toHaveBeenCalledWith([])
  })

  it('does not clear a stable status when alias cleanup no longer owns that pane', () => {
    const server = new AgentHookServer()
    server.registerPaneKeyAlias('tab-1:0', PANE, 'old-pty')
    relayStatus(server, { state: 'working', agentType: 'claude' })

    server.clearPaneKeyAliasesForPty('old-pty', { shouldClearStablePaneKey: () => false })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, state: 'working', agentType: 'claude' })
    ])
  })

  it('drops a hydrate entry whose tabId disagrees with the paneKey prefix', async () => {
    hooks.writeLastStatus({
      // Why: paneKey says tab-A but entry claims tab-B; sanitizer must drop the inconsistent row, not hydrate it.
      [TAB_A_PANE]: recentEntry({
        paneKey: TAB_A_PANE,
        tabId: 'tab-B',
        payload: claude('done', 'mismatch')
      })
    })
    const server = await hooks.start()

    expect(server.getStatusSnapshot()).toEqual([])
  })

  it('drops persisted idle Claude child rows from hydration replay', async () => {
    const receivedAt = recentTs()
    hooks.writeLastStatus({
      [PANE]: recentEntry({
        receivedAt,
        payload: {
          ...claude('done', 'finished orchestration'),
          subagents: [
            { id: 'aweb-research-8a76b7d7', state: 'idle', startedAt: receivedAt - 5000 },
            { id: 'apr-history-9b87c6e6', state: 'idle', startedAt: receivedAt - 4000 }
          ]
        }
      })
    })
    const server = await hooks.start()

    expect(replayedTo(server)).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ subagents: undefined })
      })
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        state: 'done',
        prompt: 'finished orchestration',
        subagents: undefined
      })
    ])
    // Why: migration must be one-time, else every launch re-prunes the same persisted idle rows.
    expect(hooks.readLastStatus().entries[PANE].payload.subagents).toBeUndefined()
  })

  it('restores Codex child hierarchy and reaps unconfirmed children on the next root Stop', async () => {
    const receivedAt = recentTs()
    const childId = '11111111-2222-4333-8444-555555555555'
    hooks.writeLastStatus({
      [PANE]: recentEntry({
        receivedAt,
        payload: {
          state: 'working',
          prompt: 'coordinate reviews',
          agentType: 'codex',
          model: 'gpt-5.4',
          subagents: [
            {
              id: childId,
              state: 'working',
              startedAt: receivedAt - 5000,
              agentType: 'reviewer',
              model: 'gpt-5.4-mini'
            }
          ]
        }
      })
    })
    const server = await hooks.start()
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        state: 'working',
        model: 'gpt-5.4',
        subagents: [expect.objectContaining({ id: childId, model: 'gpt-5.4-mini' })]
      })
    ])

    await postHook(
      server,
      {
        hook_event_name: 'PreToolUse',
        agent_id: childId,
        agent_type: 'reviewer',
        model: 'gpt-5.4-mini',
        tool_name: 'exec_command',
        tool_input: { cmd: 'pnpm test' }
      },
      'codex'
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        state: 'working',
        model: 'gpt-5.4',
        subagents: [expect.objectContaining({ model: 'gpt-5.4-mini' })]
      })
    ])

    await postHook(server, { hook_event_name: 'Stop', model: 'gpt-5.4' }, 'codex')
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'done', model: 'gpt-5.4', subagents: undefined })
    ])
  })
})

describe('confirming a hydrated row', () => {
  /** A server restarted after a previous run relayed these statuses for PANE. */
  async function restartAfterRelaying(
    ...statuses: Parameters<typeof relayStatus>[1][]
  ): Promise<AgentHookServer> {
    const first = await hooks.start()
    for (const status of statuses) {
      relayStatus(first, status)
    }
    return hooks.restart(first)
  }

  it('lets an identical live OSC observation confirm a hydrated row', async () => {
    const osc = {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      connectionId: null,
      payload: claude('working', 'still running')
    }
    const firstServer = await hooks.start()
    firstServer.ingestTerminalStatus(osc)
    const server = await hooks.restart(firstServer)

    const restored = row(server)
    if (!restored) {
      throw new Error('expected hydrated status')
    }
    expect(restored.restoredUnconfirmed).toBe(true)
    vi.spyOn(Date, 'now').mockReturnValue(restored.receivedAt - 1_000)
    server.ingestTerminalStatus(osc)
    const confirmed = row(server)
    expect(confirmed?.restoredUnconfirmed).toBeUndefined()
    expect(confirmed?.receivedAt).toBe(restored.receivedAt + 1)
  })

  it('does not let a hydrated Claude permission suppress the first live working event', async () => {
    const firstServer = await hooks.start()
    relayStatus(
      firstServer,
      {
        state: 'waiting',
        prompt: 'review command',
        agentType: 'claude',
        toolName: 'Bash',
        toolInput: 'dangerous command'
      },
      { hookEventName: 'PermissionRequest' }
    )
    const server = await hooks.restart(firstServer)

    relayStatus(
      server,
      { ...claude('working', 'review command'), toolName: 'Read', toolInput: 'package.json' },
      { hookEventName: 'PreToolUse' }
    )

    expect(row(server)).toMatchObject({ state: 'working', toolName: 'Read' })
    expect(row(server)?.restoredUnconfirmed).toBeUndefined()
  })

  it('does not inherit a stale tool id from hydrated Claude progress', async () => {
    const bash = {
      agentType: 'claude',
      prompt: 'run tests',
      toolName: 'Bash',
      toolInput: 'pnpm test'
    }
    const main = { toolAgentType: 'main' }
    const firstServer = await hooks.start()
    relayStatus(
      firstServer,
      { state: 'working', ...bash },
      { hookEventName: 'PreToolUse', toolUseId: 'tool-old', ...main }
    )
    const server = await hooks.restart(firstServer)

    relayStatus(
      server,
      { state: 'waiting', ...bash },
      { hookEventName: 'PermissionRequest', ...main }
    )
    relayStatus(
      server,
      { state: 'working', ...bash },
      { hookEventName: 'PostToolUse', toolUseId: 'tool-new', ...main }
    )
    expect(row(server)).toMatchObject({ state: 'working' })
  })

  it('never persists the unconfirmed flag and re-stamps it on every hydrate', async () => {
    const secondServer = await restartAfterRelaying(claude('working', 'still running'))
    secondServer.flushStatusPersistSync()
    secondServer.stop()
    expect(hooks.readLastStatusText()).not.toContain('restoredUnconfirmed')

    const thirdServer = await hooks.start()
    expect(thirdServer.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, state: 'working', restoredUnconfirmed: true })
    ])
  })

  it('refuses interrupt inference on an unconfirmed hydrated row', async () => {
    const server = await restartAfterRelaying({
      state: 'working',
      prompt: 'long task',
      agentType: 'codex'
    })

    expect(row(server)).toMatchObject({ paneKey: PANE, restoredUnconfirmed: true })
    // Why: synthesizing `done` onto a never-confirmed `working` would fabricate a transition from stale disk state.
    expect(inferInterrupt(server, 'plain-escape')).toBe(false)
    expect(row(server)).toMatchObject({ state: 'working' })
    expect(row(server)?.interrupted).toBeUndefined()
  })

  it('keeps SSH status ordering monotonic across hydration and clock rollback', async () => {
    const now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const receivedAt = now + 1_000
    hooks.writeLastStatus({
      [PANE]: recentEntry({
        connectionId: 'ssh-a',
        receivedAt,
        stateStartedAt: receivedAt,
        payload: claude('working', 'before restart')
      })
    })
    const server = await hooks.start()
    const clearListener = vi.fn()
    server.setPaneStatusClearListener(clearListener)
    server.ingestRemote(
      { paneKey: PANE, payload: { state: 'working', agentType: 'codex' } },
      'ssh-a'
    )

    expect(row(server)?.receivedAt).toBe(receivedAt + 1)
    server.clearStatusEntriesForConnection('ssh-a')
    const clearedAt = receivedAt + 2
    expect(clearListener).toHaveBeenCalledWith({
      transient: true,
      connectionId: 'ssh-a',
      clearedAt
    })
    server.ingestRemote(
      { paneKey: GOOD_PANE, isReplay: true, payload: { state: 'working', agentType: 'claude' } },
      'ssh-a'
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: GOOD_PANE,
        connectionId: 'ssh-a',
        receivedAt: clearedAt + 1
      })
    ])
  })
})

describe('what the running server writes back', () => {
  const post = (server: AgentHookServer, prompt: string) =>
    postHookEvent(server, buildBody({ hook_event_name: 'UserPromptSubmit', prompt }))

  it('clearPaneState evicts the entry from the on-disk file', async () => {
    const server = await hooks.start()
    await post(server, 'about to drop')
    server.flushStatusPersistSync()
    expect(hooks.readLastStatus().entries[PANE]).toBeTruthy()

    server.clearPaneState(PANE)
    server.flushStatusPersistSync()
    expect(hooks.readLastStatus().entries[PANE]).toBeUndefined()
  })

  it('skips a write when the serialized contents are byte-identical to the previous write', async () => {
    const server = await hooks.start()
    await post(server, 'first')
    server.flushStatusPersistSync()
    const firstMtime = statSync(hooks.lastStatusPath()).mtimeMs

    // Why: clearPaneState on a paneKey not in the cache must not trigger a redundant write (clear bails when nothing was evicted).
    server.clearPaneState(makePaneKey('non-existent', LEAF_5))
    server.flushStatusPersistSync()
    // Assert no rewrite happened: mtime unchanged after a forced sync flush.
    expect(statSync(hooks.lastStatusPath()).mtimeMs).toBe(firstMtime)
  })

  it('stop() flushes pending debounced writes synchronously', async () => {
    const server = await hooks.start()
    await post(server, 'flush me')
    // Note: do NOT call flushStatusPersistSync explicitly — let stop() do it.
    server.stop()
    // Why: stop() must synchronously drain the pending trailing-debounced timer even though we never explicitly flushed.
    expect(existsSync(hooks.lastStatusPath())).toBe(true)
    expect(hooks.readLastStatus().entries[PANE]?.payload?.prompt).toBe('flush me')
  })
})
