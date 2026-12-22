import { describe, expect, it, vi } from 'vitest'
import {
  applyTerminalPaneCloseRequest,
  retireMountedTerminalPaneSurface,
  suppressIntentionalPaneCloseExit
} from './terminal-pane-lifecycle-close'
import {
  applyTerminalScrollbackRowsToMountedPanes,
  clearQueuedInitialCwdAfterFirstPane,
  createQueuedStartupConsumer,
  getPreviousVisibleForTerminalPane,
  isTerminalPaneVisibilityResume,
  mapRestoredPaneTitlesByPaneId,
  paneOwnsQueuedStartup,
  resolvePaneLinkCwd,
  resolvePaneSeedCwd,
  resolveQueuedInitialCwd,
  replayLayoutWithOneShotParkIntent,
  shouldDetachPaneTransportOnUnmount,
  splitPaneWithOneShotStartup
} from './terminal-pane-lifecycle-primitives'

describe('applyTerminalPaneCloseRequest', () => {
  const LEAF_ID = '11111111-1111-4111-8111-111111111111'

  function requestClose(
    paneCount: number,
    detail: Partial<Parameters<typeof applyTerminalPaneCloseRequest>[0]['detail']>,
    ptyIdForLeaf?: string
  ) {
    const manager = {
      getPanes: vi.fn(() => Array.from({ length: paneCount }, (_, index) => ({ id: index + 1 }))),
      getNumericIdForLeaf: vi.fn(() => paneCount),
      closePane: vi.fn(),
      detachPaneForExternalMove: vi.fn(() => true),
      retirePanePreservingPty: vi.fn(() => true)
    }
    const closeTab = vi.fn()
    const closeTabPreservingPty = vi.fn()
    const outcome = applyTerminalPaneCloseRequest({
      detail: {
        lastPaneCloseReason: 'user',
        tabId: 'legacy-worker',
        preservePty: true,
        ...detail
      },
      manager,
      closeTab,
      closeTabPreservingPty,
      ...(ptyIdForLeaf ? { getPtyIdForLeaf: () => ptyIdForLeaf } : {})
    })
    return { outcome, manager, closeTab, closeTabPreservingPty }
  }

  it('detaches a rolled-back split surface without closing its PTY', () => {
    const { outcome, manager, closeTab, closeTabPreservingPty } = requestClose(2, {
      leafId: LEAF_ID
    })

    expect(outcome).toBe('pane')
    expect(manager.detachPaneForExternalMove).toHaveBeenCalledWith(2)
    expect(manager.closePane).not.toHaveBeenCalled()
    expect(closeTab).not.toHaveBeenCalled()
    expect(closeTabPreservingPty).not.toHaveBeenCalled()
  })

  it('uses non-destructive tab close semantics for the last rolled-back pane', () => {
    const { outcome, closeTab, closeTabPreservingPty } = requestClose(1, { paneRuntimeId: 1 })

    expect(outcome).toBe('tab')
    expect(closeTabPreservingPty).toHaveBeenCalledOnce()
    expect(closeTab).not.toHaveBeenCalled()
  })

  it('ignores a delayed rollback after the pane PTY identity changed', () => {
    const { outcome, manager, closeTabPreservingPty } = requestClose(
      1,
      { leafId: LEAF_ID, expectedPtyId: 'pty-legacy' },
      'pty-replacement'
    )

    expect(outcome).toBe('ignored')
    expect(manager.detachPaneForExternalMove).not.toHaveBeenCalled()
    expect(closeTabPreservingPty).not.toHaveBeenCalled()
  })

  it('retires a mounted rollback pane without detaching it as a movable surface', () => {
    const { outcome, manager } = requestClose(
      2,
      { leafId: LEAF_ID, retireSurface: true, expectedPtyId: 'pty-legacy' },
      'pty-legacy'
    )

    expect(outcome).toBe('pane')
    expect(manager.retirePanePreservingPty).toHaveBeenCalledWith(2)
    expect(manager.detachPaneForExternalMove).not.toHaveBeenCalled()
    expect(manager.closePane).not.toHaveBeenCalled()
  })

  it('retires mounted authority and binding while preserving the process and sleeping fence', () => {
    const paneKey = `legacy-worker:${LEAF_ID}`
    const retireAgentPaneAuthority = vi.fn()
    const syncPanePtyLayoutBinding = vi.fn()
    const clearExitedPanePtyLayoutBindingForLeaf = vi.fn()
    const clearTabPtyId = vi.fn()
    const transport = { detach: vi.fn(), destroy: vi.fn() }

    retireMountedTerminalPaneSurface({
      paneKey,
      leafId: LEAF_ID,
      paneId: 2,
      tabId: 'legacy-worker',
      ptyId: 'pty-legacy',
      retireAgentPaneAuthority,
      syncPanePtyLayoutBinding,
      clearExitedPanePtyLayoutBindingForLeaf,
      clearTabPtyId,
      transport
    })

    expect(retireAgentPaneAuthority).toHaveBeenCalledWith(paneKey, {
      preserveSleepingAgentSession: true
    })
    expect(clearExitedPanePtyLayoutBindingForLeaf).toHaveBeenCalledWith(LEAF_ID, 'pty-legacy')
    expect(syncPanePtyLayoutBinding).not.toHaveBeenCalled()
    expect(clearTabPtyId).toHaveBeenCalledWith('legacy-worker', 'pty-legacy')
    expect(transport.detach).toHaveBeenCalledOnce()
    expect(transport.destroy).not.toHaveBeenCalled()
  })
})

// Why: onPaneCreated uses paneOwnsQueuedStartup to decide whether a pane may spend the tab's queued
// startup command. Setup/issue splits borrow the same deps.startup field for their own one-shot
// payload, so a looser test would let a split pane spend a command it never runs — re-breaking
// STA-4876 for split-setup worktrees.
describe('paneOwnsQueuedStartup', () => {
  it('grants ownership only to the pane still holding the queued object', () => {
    const queuedStartup = { command: 'echo queued' }
    const deps: { startup?: { command: string; env?: Record<string, string> } | null } = {
      startup: queuedStartup
    }
    const ownershipAtConnect: boolean[] = []
    const observeConnect = (): void => {
      ownershipAtConnect.push(paneOwnsQueuedStartup(deps.startup, queuedStartup))
    }

    // Primary pane connects first and owns the queued command.
    observeConnect()
    // connectPanePty took it; the lifecycle nulls the outer slot so splits cannot replay it.
    deps.startup = null
    splitPaneWithOneShotStartup(deps, { command: 'quirky setup' }, () => {
      observeConnect()
      return { id: 2 }
    })
    splitPaneWithOneShotStartup(deps, { command: 'quirky issue' }, () => {
      observeConnect()
      return { id: 3 }
    })

    expect(ownershipAtConnect).toEqual([true, false, false])
  })

  // Why this case matters: a truthiness regression ("has a startup") passes the test above, because
  // the split payload is non-null there too. Only a structurally-identical payload separates them.
  it('denies ownership to a split payload structurally identical to the queued command', () => {
    const queuedStartup = { command: 'quirky setup' }

    expect(paneOwnsQueuedStartup({ command: 'quirky setup' }, queuedStartup)).toBe(false)
    expect(paneOwnsQueuedStartup(queuedStartup, queuedStartup)).toBe(true)
  })

  it('denies ownership when the tab queued nothing, so an unrelated pane cannot spend a slot', () => {
    expect(paneOwnsQueuedStartup(null, null)).toBe(false)
    expect(paneOwnsQueuedStartup(undefined, undefined)).toBe(false)
    expect(paneOwnsQueuedStartup({ command: 'quirky setup' }, null)).toBe(false)
  })
})

describe('createQueuedStartupConsumer', () => {
  it('withholds the consumer from a pane that does not own the queued command', () => {
    const queuedStartup = { command: 'echo queued' }
    const consume = vi.fn()

    // A setup split's borrowed payload, structurally identical to the queued command.
    expect(
      createQueuedStartupConsumer({ command: 'echo queued' }, queuedStartup, consume, () => true)
    ).toBeUndefined()
    expect(createQueuedStartupConsumer(null, queuedStartup, consume, () => true)).toBeUndefined()
    expect(consume).not.toHaveBeenCalled()
  })

  // Why: onPtySpawn fires again on hibernation wake and the respawn ladder. Spending the slot on a
  // later spawn would drop a command queued after the first launch, without ever delivering it.
  it('spends the queued command at most once across repeated spawns', () => {
    const queuedStartup = { command: 'echo queued' }
    const consume = vi.fn()

    const consumer = createQueuedStartupConsumer(queuedStartup, queuedStartup, consume, () => true)
    expect(consumer).toBeTypeOf('function')

    consumer?.()
    consumer?.()
    consumer?.()

    expect(consume).toHaveBeenCalledTimes(1)
  })

  // Why: a replacement can land before this pane's own spawn, so the one-shot guard alone still lets
  // the callback delete a command it never launched (STA-4876).
  it('leaves a command that replaced the captured one queued for its own launch', () => {
    const capturedStartup = { command: 'echo captured' }
    let pending: object | null = capturedStartup
    const consume = vi.fn(() => {
      pending = null
    })

    const consumer = createQueuedStartupConsumer(
      capturedStartup,
      capturedStartup,
      consume,
      () => pending === capturedStartup
    )
    const replacement = { command: 'echo replacement' }
    pending = replacement

    consumer?.()

    expect(consume).not.toHaveBeenCalled()
    expect(pending).toBe(replacement)
  })

  // Why: the replacement belongs to the launch that queued it, so this pane's respawn ladder must not
  // reach for it after skipping its own spent chance.
  it('does not spend a replacement on a later spawn of the same pane', () => {
    const capturedStartup = { command: 'echo captured' }
    let pending: object | null = { command: 'echo replacement' }
    const consume = vi.fn()

    const consumer = createQueuedStartupConsumer(
      capturedStartup,
      capturedStartup,
      consume,
      () => pending === capturedStartup
    )

    consumer?.()
    pending = capturedStartup
    consumer?.()

    expect(consume).not.toHaveBeenCalled()
  })
})

describe('splitPaneWithOneShotStartup', () => {
  type Deps = { startup?: { command: string; env?: Record<string, string> } | null }
  const setup = () => ({ command: 'quirky setup', env: { QUIRKY_ROLE: 'setup' } })

  function observeSplit(deps: Deps, startup: NonNullable<Deps['startup']>, id: number) {
    const seen: Deps['startup'][] = []
    const pane = splitPaneWithOneShotStartup(deps, startup, () => {
      seen.push(deps.startup ?? null)
      return { id }
    })
    return { pane, seen }
  }

  it('only exposes startup to the intentional split and clears it afterwards', () => {
    const deps: Deps = { startup: null }

    const { pane, seen } = observeSplit(deps, setup(), 2)

    expect(pane).toEqual({ id: 2 })
    expect(seen).toEqual([setup()])
    expect(deps.startup).toBeNull()
  })

  it('isolates startup payloads across sequential calls (setup then issue)', () => {
    const deps: Deps = { startup: null }

    const first = observeSplit(deps, setup(), 2)
    expect(deps.startup).toBeNull()
    const second = observeSplit(deps, { command: 'quirky issue' }, 3)

    expect([...first.seen, ...second.seen]).toEqual([setup(), { command: 'quirky issue' }])
    expect(deps.startup).toBeNull()

    const userSplitObservedStartup = ((splitPane: () => { id: number }) => {
      splitPane()
      return deps.startup ?? null
    })(() => ({ id: 4 }))

    expect(userSplitObservedStartup).toBeNull()
    expect(deps.startup).toBeNull()
  })

  it('clears startup even when splitPane throws', () => {
    const deps: Deps = { startup: null }
    const splitPane = vi.fn(() => {
      throw new Error('split failed')
    })

    expect(() => splitPaneWithOneShotStartup(deps, { command: 'quirky setup' }, splitPane)).toThrow(
      'split failed'
    )

    expect(splitPane).toHaveBeenCalledTimes(1)
    expect(deps.startup).toBeNull()
  })
})

describe('replayLayoutWithOneShotParkIntent', () => {
  it('exposes park intent to replayed panes and clears it before later splits', () => {
    const deps = { mountFollowsTerminalPark: true }
    const observedByReplayedPane: boolean[] = []

    const restored = replayLayoutWithOneShotParkIntent(deps, () => {
      observedByReplayedPane.push(deps.mountFollowsTerminalPark)
      return 'restored-panes'
    })

    expect(restored).toBe('restored-panes')
    expect(observedByReplayedPane).toEqual([true])
    // A split after replay reads the same deps object, so it must see ordinary reconnect semantics.
    expect(deps.mountFollowsTerminalPark).toBe(false)
  })

  it('clears park intent even when layout replay throws', () => {
    const deps = { mountFollowsTerminalPark: true }

    expect(() =>
      replayLayoutWithOneShotParkIntent(deps, () => {
        throw new Error('replay failed')
      })
    ).toThrow('replay failed')

    expect(deps.mountFollowsTerminalPark).toBe(false)
  })
})

describe('applyTerminalScrollbackRowsToMountedPanes', () => {
  it('updates mounted pane xterm scrollback options only when needed', () => {
    const firstOptions = { scrollback: 1_000 }
    const secondOptions = { scrollback: 5_000 }
    const firstTerminal = { options: firstOptions }
    let secondWrites = 0
    const secondTerminal = {
      options: {
        get scrollback() {
          return secondOptions.scrollback
        },
        set scrollback(value: number | undefined) {
          secondWrites += 1
          secondOptions.scrollback = value ?? 0
        }
      }
    }
    const manager = {
      getPanes: vi.fn(() => [{ terminal: firstTerminal }, { terminal: secondTerminal }])
    }

    applyTerminalScrollbackRowsToMountedPanes(manager, 5_000)

    expect(firstTerminal.options.scrollback).toBe(5_000)
    expect(secondOptions.scrollback).toBe(5_000)
    expect(secondWrites).toBe(0)
    expect(manager.getPanes).toHaveBeenCalledTimes(1)
  })
})

describe('shouldDetachPaneTransportOnUnmount', () => {
  const tab = (id: string, ptyId: string, extra: { defaultTitle?: string } = {}) => ({
    id,
    ptyId,
    worktreeId: 'wt-1',
    title: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...extra
  })
  const remotePtyId = 'remote:env@@term-1'

  it.each([
    {
      title: 'detaches when the tab still owns the transport PTY',
      tabStillExists: true,
      tabId: 'tab-1',
      ptyId: remotePtyId,
      worktreeTabs: [],
      detach: true
    },
    {
      title: 'detaches when a mirrored replacement tab owns the same PTY',
      tabStillExists: false,
      tabId: 'local-tab',
      ptyId: remotePtyId,
      worktreeTabs: [tab('web-terminal-host-tab', remotePtyId, { defaultTitle: 'Terminal 1' })],
      detach: true
    },
    {
      title: 'detaches when closeTab already owns provider shutdown for the removed tab',
      tabStillExists: false,
      tabId: 'tab-1',
      ptyId: remotePtyId,
      worktreeTabs: [],
      detach: true
    },
    {
      title: 'destroys an ID-less transport so a pending spawn cannot outlive unmount',
      tabStillExists: false,
      tabId: 'tab-1',
      ptyId: null,
      worktreeTabs: [],
      detach: false
    },
    {
      title: 'detaches a removed automation pane after closeTab takes teardown authority',
      tabStillExists: false,
      tabId: 'automation-tab',
      ptyId: 'automation-pty',
      worktreeTabs: [tab('unrelated-tab', 'unrelated-pty')],
      detach: true
    }
  ])('$title', ({ tabStillExists, tabId, ptyId, worktreeTabs, detach }) => {
    expect(shouldDetachPaneTransportOnUnmount({ tabStillExists, tabId, ptyId, worktreeTabs })).toBe(
      detach
    )
  })
})

describe('mapRestoredPaneTitlesByPaneId', () => {
  it('restores persisted pane titles onto newly-created pane ids', () => {
    const restoredPaneByLeafId = new Map([
      ['11111111-1111-4111-8111-111111111111', 7],
      ['22222222-2222-4222-8222-222222222222', 3]
    ])

    expect(
      mapRestoredPaneTitlesByPaneId(
        {
          '11111111-1111-4111-8111-111111111111': 'build logs',
          '22222222-2222-4222-8222-222222222222': 'test runner'
        },
        restoredPaneByLeafId
      )
    ).toEqual({
      7: 'build logs',
      3: 'test runner'
    })
  })

  it('ignores stale leaf ids and empty persisted titles', () => {
    expect(
      mapRestoredPaneTitlesByPaneId(
        {
          '11111111-1111-4111-8111-111111111111': 'build logs',
          '22222222-2222-4222-8222-222222222222': '',
          '33333333-3333-4333-8333-333333333333': 'closed pane'
        },
        new Map([['11111111-1111-4111-8111-111111111111', 2]])
      )
    ).toEqual({ 2: 'build logs' })
  })
})

describe('resolveQueuedInitialCwd', () => {
  it('consumes the queued initial cwd once when the ref is unset', () => {
    const consumeTabInitialCwd = vi.fn(() => '/repo/packages/web')

    expect(resolveQueuedInitialCwd(undefined, consumeTabInitialCwd, '/repo')).toEqual({
      queuedInitialCwd: '/repo/packages/web',
      startupCwd: '/repo/packages/web'
    })
    expect(consumeTabInitialCwd).toHaveBeenCalledTimes(1)
  })

  it('reuses the existing queued state without re-reading the store', () => {
    const consumeTabInitialCwd = vi.fn(() => '/repo/packages/web')

    expect(resolveQueuedInitialCwd(null, consumeTabInitialCwd, '/repo')).toEqual({
      queuedInitialCwd: null,
      startupCwd: '/repo'
    })
    expect(resolveQueuedInitialCwd('/repo/packages/web', consumeTabInitialCwd, '/repo')).toEqual({
      queuedInitialCwd: '/repo/packages/web',
      startupCwd: '/repo/packages/web'
    })
    expect(consumeTabInitialCwd).not.toHaveBeenCalled()
  })
})

describe('clearQueuedInitialCwdAfterFirstPane', () => {
  it('clears the one-shot cwd and restores the default cwd after the first pane', () => {
    expect(
      clearQueuedInitialCwdAfterFirstPane('/repo/packages/web', '/repo', '/repo/packages/web')
    ).toEqual({
      queuedInitialCwd: null,
      ptyCwd: '/repo'
    })
  })

  it('leaves the cwd unchanged when no one-shot override is queued', () => {
    expect(clearQueuedInitialCwdAfterFirstPane(null, '/repo', '/repo')).toEqual({
      queuedInitialCwd: null,
      ptyCwd: '/repo'
    })
  })
})

describe('resolvePaneLinkCwd', () => {
  it.each([
    {
      title: 'prefers the pane-specific cwd when one has been seeded or confirmed',
      cached: new Map([[2, { cwd: '/repo/packages/web', confirmed: false }]]),
      cwd: '/repo/packages/web'
    },
    {
      title: 'falls back to the lifecycle startup cwd when the pane has no cached cwd yet',
      cached: new Map<number, { cwd: string; confirmed: boolean }>(),
      cwd: '/repo'
    }
  ])('$title', ({ cached, cwd }) => {
    expect(resolvePaneLinkCwd(cached, 2, '/repo')).toBe(cwd)
  })
})

describe('resolvePaneSeedCwd', () => {
  it.each([
    {
      title: 'prefers the inherited split cwd before OSC 7 confirms the pane cwd',
      split: '/repo/packages/web',
      cwd: '/repo/packages/web'
    },
    {
      title: 'falls back to the lifecycle cwd when the pane has no split override',
      split: undefined,
      cwd: '/repo'
    }
  ])('$title', ({ split, cwd }) => {
    expect(resolvePaneSeedCwd(split, '/repo')).toBe(cwd)
  })
})

describe('suppressIntentionalPaneCloseExit', () => {
  it.each([
    {
      title:
        'suppresses the pane PTY exit before intentional close teardown destroys the transport',
      ptyId: 'pty-pane-2',
      suppressed: [['pty-pane-2']]
    },
    {
      title: 'does not suppress natural PTY exits that already cleared the transport id',
      ptyId: null,
      suppressed: []
    }
  ])('$title', ({ ptyId, suppressed }) => {
    const suppressPtyExit = vi.fn()

    expect(suppressIntentionalPaneCloseExit({ getPtyId: () => ptyId }, suppressPtyExit)).toBe(ptyId)
    expect(suppressPtyExit.mock.calls).toEqual(suppressed)
  })
})

describe('terminal pane visibility resume tracking', () => {
  it('ignores previous visibility from a different terminal identity', () => {
    const previousVisible = (tabId: string, cwd: string, nextTabId: string, nextCwd: string) =>
      getPreviousVisibleForTerminalPane({
        previous: { tabId, cwd, isVisible: false },
        tabId: nextTabId,
        cwd: nextCwd
      })

    expect(previousVisible('tab-old', '/repo', 'tab-new', '/repo')).toBeNull()
    expect(previousVisible('tab-1', '/repo-old', 'tab-1', '/repo-new')).toBeNull()
    expect(previousVisible('tab-1', '/repo', 'tab-1', '/repo')).toBe(false)
  })

  it.each([
    [null, true, false],
    [true, true, false],
    [true, false, false],
    [false, true, true]
  ])(
    'identifies only hidden-to-visible changes as visibility resumes (%s -> %s)',
    (previousIsVisible, isVisible, resumed) => {
      expect(isTerminalPaneVisibilityResume({ previousIsVisible, isVisible })).toBe(resumed)
    }
  )
})
