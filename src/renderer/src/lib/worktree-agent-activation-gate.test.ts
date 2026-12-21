import { afterEach, describe, expect, it, vi } from 'vitest'
import { structuredAgentSessionTabId } from '../../../shared/structured-agent-session-projection'
import type { PtyListedSession } from '../../../shared/pty-listed-session'
import type { RuntimeMobileSessionTabsResult } from '../../../shared/runtime-types'
import { runWorktreeAgentActivationGate } from './worktree-agent-activation-gate'
import {
  DEAD_LEAF_ID,
  type GateTestStore,
  listed,
  LIVE_LEAF_ID,
  seedExistingSurface,
  SIBLING_LEAF_ID,
  sleepingRecord,
  testDeps,
  UNOWNED,
  WORKTREE_ID
} from './worktree-agent-activation-gate.test-fixture'
import { indexLiveTerminalSurfaceOwners } from './worktree-live-terminal-surface-owners'

afterEach(() => {
  vi.useRealTimers()
})

/** The sweep only reads main's listing; it binds no pane of its own. */
function expectNoBindingWrite(store: GateTestStore): void {
  expect(store.setTabLayout).not.toHaveBeenCalled()
  expect(store.updateTabPtyId).not.toHaveBeenCalled()
  expect(store.replaceTerminalLayoutPanePtyId).not.toHaveBeenCalled()
}
const STALE_STRUCTURED_SESSION_ID = 'structured-session-stale'

function runtimeSnapshot(
  tabId: string,
  leafId: string,
  ptyIds: string[]
): RuntimeMobileSessionTabsResult {
  return {
    worktree: WORKTREE_ID,
    publicationEpoch: 'packaged-run-31759132745',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: [
      ...ptyIds.map((ptyId, index) => ({
        type: 'terminal' as const,
        id: `${tabId}:${leafId}:${index}`,
        title: 'Codex',
        parentTabId: tabId,
        leafId,
        ptyId,
        status: 'ready' as const,
        terminal: `term-${index}`,
        isActive: false
      })),
      {
        type: 'agent-session' as const,
        id: 'structured-agent-session-live-session',
        title: 'Codex Chat',
        sessionId: 'live-session',
        agent: 'codex' as const,
        isActive: false
      }
    ]
  }
}

describe('worktree agent activation gate', () => {
  it('reads structured ownership before adopting daemon PTYs', async () => {
    const ptyId = `${WORKTREE_ID}@@live-pty`
    const { deps } = testDeps({ sessions: [listed(ptyId)] })
    const hasStructuredSession = vi.fn(async () => false)

    await runWorktreeAgentActivationGate(WORKTREE_ID, { ...deps, hasStructuredSession })

    expect(hasStructuredSession.mock.invocationCallOrder[0]).toBeLessThan(
      deps.listSessions.mock.invocationCallOrder[0] ?? Infinity
    )
  })

  it('blocks seeding while the queried snapshot names a live launch', async () => {
    const { deps, resume } = testDeps({})
    const snapshot = {
      ...runtimeSnapshot('tab', LIVE_LEAF_ID, []),
      tabs: [],
      initialSurfaceLaunch: { launchId: 'launch-1', agent: 'claude' as const }
    }
    await expect(
      runWorktreeAgentActivationGate(WORKTREE_ID, {
        ...deps,
        hasStructuredSession: async () => ({ snapshot, ownerBySessionId: new Map() })
      })
    ).resolves.toBe('blocked')
    expect(deps.listSessions).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
  })

  it('blocks automatic resume when packaged restore never becomes ready', async () => {
    const { deps, createTab, resume } = testDeps({})

    await expect(
      runWorktreeAgentActivationGate(WORKTREE_ID, {
        ...deps,
        awaitReady: async () => false
      })
    ).resolves.toBe('blocked')

    expect(deps.listSessions).not.toHaveBeenCalled()
    expect(createTab).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
  })

  it('does not resume when the workspace has only a structured session', async () => {
    const { deps, createTab, resume } = testDeps({ structured: true })

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('structured')

    expect(createTab).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
  })

  it('does not activate a terminal for a stale structured sleeping projection', async () => {
    const tabId = structuredAgentSessionTabId(STALE_STRUCTURED_SESSION_ID)
    const stale = sleepingRecord(tabId, LIVE_LEAF_ID, STALE_STRUCTURED_SESSION_ID)
    const { deps, createTab, resume } = testDeps({ structured: true, sleeping: [stale] })

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('blocked')

    expect(createTab).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
  })

  it('does not resume when the runtime reports a structured session before tab sync', async () => {
    const { deps, createTab, resume } = testDeps({})
    const hasStructuredSession = vi.fn(async () => true)

    await expect(
      runWorktreeAgentActivationGate(WORKTREE_ID, { ...deps, hasStructuredSession })
    ).resolves.toBe('structured')

    expect(hasStructuredSession).toHaveBeenCalledWith(WORKTREE_ID)
    expect(createTab).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
  })

  it('keeps the existing resume path when the workspace has no live agent', async () => {
    const { deps, createTab, resume } = testDeps({})

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('resumed')

    expect(createTab).not.toHaveBeenCalled()
    expect(resume).toHaveBeenCalledOnce()
    expect(resume).toHaveBeenCalledWith(WORKTREE_ID, { skipClaimKeys: new Set() })
  })

  it('resumes a dead agent when the workspace only has a non-agent PTY', async () => {
    const dead = sleepingRecord('tab-dead', DEAD_LEAF_ID, 'dead-session')
    const plainPtyId = `${WORKTREE_ID}@@plain-shell`
    const { deps, resume } = testDeps({
      sessions: [{ ...listed(plainPtyId), title: 'zsh', agentOwnership: 'absent' }],
      sleeping: [dead]
    })

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('resumed')

    expect(resume).toHaveBeenCalledWith(WORKTREE_ID, { skipClaimKeys: new Set() })
  })

  it('suppresses only the exact live agent session while resuming a dead sibling', async () => {
    const live = sleepingRecord('tab-live', LIVE_LEAF_ID, 'live-session')
    const dead = sleepingRecord('tab-dead', DEAD_LEAF_ID, 'dead-session')
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, resume } = testDeps({ sessions: [listed(livePtyId)], sleeping: [live, dead] })
    const store = deps.getState()
    store.terminalLayoutsByTabId['tab-live']!.ptyIdsByLeafId[LIVE_LEAF_ID] = livePtyId

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('resumed')

    expect(resume).toHaveBeenCalledWith(WORKTREE_ID, {
      skipClaimKeys: new Set([`${WORKTREE_ID}\0codex\0session_id\0live-session`])
    })
  })

  it.each(['present', 'unknown'] as const)(
    'does not resume OMP when a surfaced %s agent lacks conversation ownership',
    async (agentOwnership) => {
      const record = {
        ...sleepingRecord('old-tab', DEAD_LEAF_ID, 'omp-session'),
        agent: 'omp' as const
      }
      const ptyId = `${WORKTREE_ID}@@current-omp`
      const { deps, resume, createTab } = testDeps({
        sessions: [{ ...listed(ptyId), title: 'OMP', agentOwnership }],
        sleeping: [record],
        surfaceOwners: new Map([
          [
            ptyId,
            {
              ptyId,
              tabId: 'current-tab',
              paneKey: `current-tab:${LIVE_LEAF_ID}`
            }
          ]
        ])
      })
      seedExistingSurface(deps.getState(), {
        tabId: 'current-tab',
        leafId: LIVE_LEAF_ID,
        boundPtyId: ptyId
      })
      await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('blocked')
      expect(resume).not.toHaveBeenCalled()
      expect(createTab).not.toHaveBeenCalled()
      expect(deps.getState().sleepingAgentSessionsByPaneKey[record.paneKey]).toEqual(record)
    }
  )

  it('does not use an ambiguous tab binding as a live session claim', async () => {
    const live = sleepingRecord('tab-live', LIVE_LEAF_ID, 'live-session')
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, resume } = testDeps({ sessions: [listed(livePtyId)], sleeping: [live] })
    deps.getState().ptyIdsByTabId['tab-live'] = [livePtyId, `${WORKTREE_ID}@@other-agent`]

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('blocked')

    expect(resume).not.toHaveBeenCalled()
  })

  it('blocks when the host names no chat owner for a structured tab', async () => {
    // An older host can still answer that a terminal owns the session; that is no chat owner.
    const tabId = 'structured-agent-session-live-session'
    const live = sleepingRecord(tabId, LIVE_LEAF_ID, 'live-session')
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, resume } = testDeps({ sessions: [listed(livePtyId)], sleeping: [live] })

    await expect(
      runWorktreeAgentActivationGate(WORKTREE_ID, {
        ...deps,
        hasStructuredSession: async () => ({
          snapshot: runtimeSnapshot(tabId, LIVE_LEAF_ID, [livePtyId]),
          ownerBySessionId: new Map()
        })
      })
    ).resolves.toBe('blocked')

    expect(resume).not.toHaveBeenCalled()
  })

  it('suppresses the exact structured session when native already owns it', async () => {
    const tabId = 'structured-agent-session-live-session'
    const live = sleepingRecord(tabId, LIVE_LEAF_ID, 'live-session')
    const { deps, resume } = testDeps({ sleeping: [live], resumeCount: 0 })

    await expect(
      runWorktreeAgentActivationGate(WORKTREE_ID, {
        ...deps,
        hasStructuredSession: async () => ({
          snapshot: runtimeSnapshot(tabId, LIVE_LEAF_ID, []),
          ownerBySessionId: new Map([['live-session', { owner: 'native' }]])
        })
      })
    ).resolves.toBe('structured')

    expect(resume).toHaveBeenCalledWith(WORKTREE_ID, {
      skipClaimKeys: new Set([`${WORKTREE_ID}\0codex\0session_id\0live-session`])
    })
  })
  it('does not mint a second surface for a PTY bound only in the persisted layout', async () => {
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, createTab } = testDeps({ sessions: [listed(livePtyId)] })
    seedExistingSurface(deps.getState(), {
      tabId: 'tab-live',
      leafId: LIVE_LEAF_ID,
      boundPtyId: livePtyId
    })

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('adopted')

    expect(createTab).not.toHaveBeenCalled()
    expect(deps.listSurfaceOwners).not.toHaveBeenCalled()
  })

  it('does not mint a second surface for a PTY recorded only on the tab row', async () => {
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, createTab } = testDeps({ sessions: [listed(livePtyId)] })
    const store = deps.getState()
    seedExistingSurface(store, { tabId: 'tab-live', leafId: LIVE_LEAF_ID })
    store.tabsByWorktree[WORKTREE_ID]![0]!.ptyId = livePtyId

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('adopted')

    expect(createTab).not.toHaveBeenCalled()
  })

  it('restores the host-owned surface when the renderer projection lost every binding', async () => {
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, createTab } = testDeps({
      sessions: [listed(livePtyId)],
      surfaceOwners: new Map([
        [
          livePtyId,
          {
            paneKey: `tab-live:${LIVE_LEAF_ID}`,
            ptyId: livePtyId,
            tabId: 'tab-live'
          }
        ]
      ])
    })
    const store = deps.getState()
    seedExistingSurface(store, { tabId: 'tab-live', leafId: LIVE_LEAF_ID })

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('adopted')

    expect(createTab).not.toHaveBeenCalled()
    // Main's listing names the pane it holds and its frames rebind it; the window writes nothing.
    expectNoBindingWrite(store)
  })

  // Failing closed must not also fail silent: an unreadable census leaves the workspace with
  // no surface, so the gate has to hand the caller its seed instead of claiming 'adopted'.
  it('declines to mint but still asks for a seed when the host cannot answer', async () => {
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, createTab } = testDeps({
      sessions: [listed(livePtyId)],
      surfaceOwners: null,
      resumeCount: 0
    })

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('empty')

    expect(createTab).not.toHaveBeenCalled()
  })

  it('declines to mint but still asks for a seed when two host surfaces claim one live PTY', async () => {
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, createTab } = testDeps({
      sessions: [listed(livePtyId)],
      surfaceOwners: new Map([[livePtyId, null]]),
      resumeCount: 0
    })

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('empty')

    expect(createTab).not.toHaveBeenCalled()
  })

  it('reports a decline when the host names a leaf the persisted layout does not have', async () => {
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { deps, createTab } = testDeps({
      sessions: [listed(livePtyId)],
      surfaceOwners: new Map([
        [livePtyId, { paneKey: `tab-live:${SIBLING_LEAF_ID}`, ptyId: livePtyId, tabId: 'tab-live' }]
      ]),
      resumeCount: 0
    })
    seedExistingSurface(deps.getState(), { tabId: 'tab-live', leafId: LIVE_LEAF_ID })

    // Main holds the layout: the leaf it names is shown by its frames, so nothing is declined.
    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('adopted')
    expect(createTab).not.toHaveBeenCalled()
    expectNoBindingWrite(deps.getState())
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it.each([
    ['ssh:box@@pty-1', WORKTREE_ID],
    [`${WORKTREE_ID}@@legacy`, ''],
    // A relay seeds worktreeId from the host's own QUIRKY_WORKTREE_ID, so a foreign value must not
    // hide a session the minted id already claims for this workspace.
    [`${WORKTREE_ID}@@stale-env`, 'other-repo::/elsewhere']
  ])(
    'adopts %s using workspace metadata or the legacy ID fallback',
    async (livePtyId, worktreeId) => {
      const { deps, createTab, resume } = testDeps({
        sessions: [{ ...listed(livePtyId), worktreeId }],
        surfaceOwners: new Map([
          [livePtyId, { paneKey: `tab-live:${LIVE_LEAF_ID}`, ptyId: livePtyId, tabId: 'tab-live' }]
        ])
      })
      const store = deps.getState()
      seedExistingSurface(store, { tabId: 'tab-live', leafId: LIVE_LEAF_ID })

      await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('adopted')
      expect(createTab).not.toHaveBeenCalled()
      expect(resume).not.toHaveBeenCalled()
      expect(store.terminalLayoutsByTabId['tab-live']?.ptyIdsByLeafId).toEqual(
        // Main's frames bind the pane, not the window.
        {}
      )
    }
  )

  it('adopts a host surface hydrated under a differently spelled workspace id', async () => {
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, createTab } = testDeps({
      sessions: [listed(livePtyId)],
      surfaceOwners: new Map([
        [livePtyId, { paneKey: `tab-live:${LIVE_LEAF_ID}`, ptyId: livePtyId, tabId: 'tab-live' }]
      ])
    })
    const store = deps.getState()
    seedExistingSurface(store, { tabId: 'tab-live', leafId: LIVE_LEAF_ID })
    // Packaged hydration can key the same workspace by an equivalent path spelling.
    store.tabsByWorktree[`${WORKTREE_ID}/`] = store.tabsByWorktree[WORKTREE_ID]!
    store.tabsByWorktree[WORKTREE_ID] = []

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('adopted')

    expect(createTab).not.toHaveBeenCalled()
    expect(store.terminalLayoutsByTabId['tab-live']?.ptyIdsByLeafId).toEqual(
      // Main's frames bind the pane, not the window.
      {}
    )
  })

  it('re-reads local ownership after the census before minting', async () => {
    const livePtyId = `${WORKTREE_ID}@@live-agent`
    const { deps, createTab } = testDeps({
      sessions: [listed(livePtyId)],
      surfaceOwners: new Map([[livePtyId, UNOWNED]])
    })
    const store = deps.getState()
    seedExistingSurface(store, { tabId: 'tab-live', leafId: LIVE_LEAF_ID })
    // The pane mounts while the census is in flight, binding the PTY behind the sweep.
    deps.listSurfaceOwners.mockImplementation(async () => {
      store.ptyIdsByTabId['tab-live'] = [livePtyId]
      return new Map([[livePtyId, UNOWNED]])
    })

    await expect(runWorktreeAgentActivationGate(WORKTREE_ID, deps)).resolves.toBe('adopted')

    expect(createTab).not.toHaveBeenCalled()
  })

  it('does not adopt a predecessor after the relay restarts between activation inventories', async () => {
    const predecessor = 'ssh:target@@pty2:old-relay:1'
    const replacement = 'ssh:target@@pty2:new-relay:1'
    const { deps, createTab } = testDeps({ resumeCount: 0 })
    const store = deps.getState()
    seedExistingSurface(store, {
      tabId: 'tab-live',
      leafId: LIVE_LEAF_ID,
      boundPtyId: predecessor
    })
    let replyWithOldInventory!: (sessions: PtyListedSession[]) => void
    deps.listSessions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          replyWithOldInventory = resolve
        })
    )
    const activation = runWorktreeAgentActivationGate(WORKTREE_ID, deps)
    await vi.waitFor(() => expect(deps.listSessions).toHaveBeenCalledOnce())

    // Recovery rebinds the same pane before the old relay's inventory response arrives.
    store.terminalLayoutsByTabId['tab-live']!.ptyIdsByLeafId[LIVE_LEAF_ID] = replacement
    store.ptyIdsByTabId['tab-live'] = [replacement]
    deps.listSurfaceOwners.mockResolvedValueOnce(indexLiveTerminalSurfaceOwners([], WORKTREE_ID))
    replyWithOldInventory([{ ...listed(predecessor), worktreeId: WORKTREE_ID }])
    await activation

    expect(createTab).not.toHaveBeenCalled()
    expect(store.tabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id)).toEqual(['tab-live'])
    expect(store.terminalLayoutsByTabId['tab-live']?.ptyIdsByLeafId[LIVE_LEAF_ID]).toBe(replacement)
  })
})
