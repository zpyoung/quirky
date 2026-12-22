import { describe, expect, it } from 'vitest'
import { buildMobileSessionTabSnapshots } from './sync-runtime-graph/mobile-session-snapshots'
import { registerRuntimeTerminalTab } from './mounted-terminal-tab-registry'
import {
  leafLayout,
  leftRightGroupSplit,
  makeAgentStatusEntry,
  makeGraphState,
  openFile,
  splitLayout,
  tabGroup,
  terminalTab,
  unifiedTab,
  browserPage,
  browserWorkspace
} from './sync-runtime-graph-test-harness'
import { getDefaultSettings } from '../../../shared/constants'

const LEAF = '11111111-1111-4111-8111-111111111111'
const SECOND_LEAF = '22222222-2222-4222-8222-222222222222'
const DRAFT_URL = 'https://github.com/o/r/issues/12'

/** One terminal tab `term-1` with a single bound leaf. */
function singleTerminalState(tab: object, overrides: Parameters<typeof makeGraphState>[0] = {}) {
  return makeGraphState({
    tabsByWorktree: { 'wt-1': [{ id: 'term-1', ...tab }] },
    terminalLayoutsByTabId: { 'term-1': leafLayout(LEAF, 'pty-1') },
    ...overrides
  })
}

/** One group holding one unified terminal tab. */
function groupedTerminalState(
  unifiedId: string,
  tabId: string,
  ptyId: string,
  title: string,
  layout: object,
  tab: object = {},
  unifiedTitle = title
) {
  return makeGraphState({
    activeGroupIdByWorktree: { 'wt-1': 'group-1' },
    groupsByWorktree: { 'wt-1': [tabGroup('group-1', unifiedId)] },
    unifiedTabsByWorktree: {
      'wt-1': [unifiedTab(unifiedId, 'terminal', tabId, unifiedTitle)]
    },
    tabsByWorktree: {
      'wt-1': [terminalTab(tabId, title, { ptyId, defaultTitle: title, ...tab })]
    },
    terminalLayoutsByTabId: { [tabId]: layout }
  })
}

function registerMobileTestSurface(args: {
  tabId: string
  leafIds: string[]
  activeLeafId: string
  launchAgentLeafId: string | null
}): {
  unregister: () => void
  setTopology: (leafIds: string[], activeLeafId: string) => void
} {
  let leafIds = [...args.leafIds]
  let activeLeafId = args.activeLeafId
  const paneIdByLeafId = new Map(args.leafIds.map((leafId, index) => [leafId, index + 1]))
  const manager = {
    getPanes: () => leafIds.map((leafId) => ({ id: paneIdByLeafId.get(leafId)!, leafId })),
    getActivePane: () => {
      const paneId = paneIdByLeafId.get(activeLeafId)
      return !paneId || !leafIds.includes(activeLeafId)
        ? null
        : { id: paneId, leafId: activeLeafId }
    },
    getLeafId: (paneId: number) =>
      leafIds.find((leafId) => paneIdByLeafId.get(leafId) === paneId) ?? null,
    getNumericIdForLeaf: (leafId: string) =>
      leafIds.includes(leafId) ? (paneIdByLeafId.get(leafId) ?? null) : null
  }
  return {
    unregister: registerRuntimeTerminalTab({
      tabId: args.tabId,
      worktreeId: 'wt-1',
      getManager: () => manager as never,
      getContainer: () => null,
      getPtyIdForPane: (paneId) => `pty-${paneId}`,
      getTabWideAgentHintLeafId: () => args.launchAgentLeafId
    }),
    setTopology: (nextLeafIds, nextActiveLeafId) => {
      leafIds = [...nextLeafIds]
      activeLeafId = nextActiveLeafId
    }
  }
}

describe('terminal mobile session layout publication', () => {
  it('publishes large tab groups without using argument-list spreads', () => {
    const tabCount = 130_000
    const openFiles = Array.from({ length: tabCount }, (_, index) => openFile(`file-${index}.ts`))
    const unifiedTabs = openFiles.map((file, index) =>
      unifiedTab(`editor-tab-${index}`, 'editor', file.id, `file-${index}.ts`)
    )
    const state = makeGraphState({
      activeGroupIdByWorktree: { 'wt-1': 'group-1' },
      activeFileIdByWorktree: { 'wt-1': openFiles[0]!.id },
      groupsByWorktree: {
        'wt-1': [
          tabGroup(
            'group-1',
            unifiedTabs[0]!.id,
            unifiedTabs.map((tab) => tab.id)
          )
        ]
      },
      unifiedTabsByWorktree: { 'wt-1': unifiedTabs },
      openFiles
    })

    const snapshot = buildMobileSessionTabSnapshots(state)[0]

    expect(snapshot?.tabs).toHaveLength(tabCount)
    expect(snapshot?.tabs[0]?.id).toBe('editor-tab-0')
    expect(snapshot?.tabs.at(-1)?.id).toBe(`editor-tab-${tabCount - 1}`)
  })

  it('publishes terminal parent layout so remote clients can keep split panes grouped', () => {
    // Fresh objects per call, so the expectations never alias what the publisher was handed.
    const ptyIds = () => ({ [LEAF]: 'pty-left', [SECOND_LEAF]: 'pty-right' })
    const splitPanes = () =>
      splitLayout([LEAF, SECOND_LEAF], SECOND_LEAF, { ptyIdsByLeafId: ptyIds() })
    const state = groupedTerminalState(
      'unified-term-1',
      'term-1',
      'pty-1',
      'Terminal',
      splitPanes()
    )

    const parentTabId = 'term-1'
    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toMatchObject([
      {
        type: 'terminal',
        parentTabId,
        leafId: LEAF,
        ptyId: 'pty-left',
        parentLayout: {
          root: splitPanes().root,
          activeLeafId: SECOND_LEAF,
          ptyIdsByLeafId: ptyIds()
        },
        isActive: false
      },
      {
        type: 'terminal',
        parentTabId,
        leafId: SECOND_LEAF,
        ptyId: 'pty-right',
        parentLayout: { activeLeafId: SECOND_LEAF, ptyIdsByLeafId: ptyIds() },
        isActive: true
      }
    ])
  })

  it('publishes split tab groups so remote clients mirror terminal tab splits', () => {
    const state = makeGraphState({
      activeGroupIdByWorktree: { 'wt-1': 'group-right' },
      groupsByWorktree: {
        'wt-1': [tabGroup('group-left', 'term-left'), tabGroup('group-right', 'term-right')]
      },
      layoutByWorktree: { 'wt-1': leftRightGroupSplit() },
      unifiedTabsByWorktree: {
        'wt-1': [
          unifiedTab('term-left', 'terminal', 'term-left', 'Left', 'group-left'),
          unifiedTab('term-right', 'terminal', 'term-right', 'Right', 'group-right')
        ]
      },
      tabsByWorktree: {
        'wt-1': [
          terminalTab('term-left', 'Left', { ptyId: 'pty-left' }),
          terminalTab('term-right', 'Right', { ptyId: 'pty-right' })
        ]
      },
      terminalLayoutsByTabId: {
        'term-left': leafLayout(LEAF, 'pty-left'),
        'term-right': leafLayout(SECOND_LEAF, 'pty-right')
      }
    })

    const snapshot = buildMobileSessionTabSnapshots(state)[0]

    expect(snapshot?.tabs.map((tab) => tab.id)).toEqual([
      `term-left::${LEAF}`,
      `term-right::${SECOND_LEAF}`
    ])
    expect(snapshot?.tabGroups).toEqual([
      { id: 'group-left', activeTabId: 'term-left', tabOrder: ['term-left'], recentTabIds: [] },
      { id: 'group-right', activeTabId: 'term-right', tabOrder: ['term-right'], recentTabIds: [] }
    ])
    expect(snapshot?.tabGroupLayout).toEqual(leftRightGroupSplit())
  })

  it('publishes the active tab from the active split group', () => {
    const url = 'https://example.test'
    const state = makeGraphState({
      activeGroupIdByWorktree: { 'wt-1': 'group-right' },
      groupsByWorktree: {
        'wt-1': [tabGroup('group-left', 'browser-left'), tabGroup('group-right', 'term-right')]
      },
      unifiedTabsByWorktree: {
        'wt-1': [
          unifiedTab('browser-left', 'browser', 'browser-1', 'Browser', 'group-left'),
          unifiedTab('term-right', 'terminal', 'term-right', 'Terminal', 'group-right')
        ]
      },
      tabsByWorktree: {
        'wt-1': [terminalTab('term-right', 'Terminal', { ptyId: 'pty-right' })]
      },
      terminalLayoutsByTabId: { 'term-right': leafLayout(SECOND_LEAF, 'pty-right') },
      browserTabsByWorktree: { 'wt-1': [browserWorkspace('browser-1', url, 'Browser')] },
      browserPagesByWorkspace: { 'browser-1': [browserPage('browser-1', url, 'Browser')] }
    })

    const snapshot = buildMobileSessionTabSnapshots(state)[0]

    expect(snapshot?.activeTabId).toBe(`term-right::${SECOND_LEAF}`)
    expect(snapshot?.tabs.find((tab) => tab.id === 'browser-left')).toMatchObject({
      isActive: false
    })
  })

  it('does not publish web-mirrored terminal tabs back to the host session', () => {
    const ptyId = 'remote:env-1@@terminal-1'
    const state = groupedTerminalState(
      'web-unified-term-1',
      'web-terminal-host-tab-1',
      ptyId,
      'Terminal',
      leafLayout(LEAF, ptyId)
    )

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toEqual([])
  })

  it('publishes legacy web-prefixed host terminal tabs when they own local PTYs', () => {
    const tabId = 'web-terminal-local-host-tab'
    const ptyId = 'wt-1@@local-pty-1'
    const state = groupedTerminalState(tabId, tabId, ptyId, 'Terminal 5', leafLayout(LEAF, ptyId))

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toMatchObject([
      {
        type: 'terminal',
        id: `${tabId}::${LEAF}`,
        parentTabId: tabId,
        ptyId,
        title: 'Terminal 5',
        isActive: true
      }
    ])
  })

  it('does not publish stale single-pane tab labels as pane titles', () => {
    const state = groupedTerminalState(
      'unified-term-1',
      'term-1',
      'pty-1',
      'Terminal 1',
      leafLayout(LEAF, 'pty-1', { titlesByLeafId: { [LEAF]: 'Nightly audit' } }),
      { customTitle: 'Nightly audit' },
      'Nightly audit'
    )

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs[0]).toMatchObject({
      type: 'terminal',
      title: 'Nightly audit',
      parentLayout: {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        ptyIdsByLeafId: { [LEAF]: 'pty-1' }
      }
    })
    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs[0]).not.toHaveProperty(
      'parentLayout.titlesByLeafId'
    )
  })

  it('keeps pane-owned titles across split parking', () => {
    const splitState = makeGraphState({
      tabsByWorktree: {
        'wt-1': [{ id: 'term-1', title: 'Leaked tab title', customTitle: null }]
      },
      terminalLayoutsByTabId: {
        'term-1': splitLayout([LEAF, SECOND_LEAF], LEAF, {
          titlesByLeafId: { [LEAF]: 'agent pane', [SECOND_LEAF]: 'shell pane' }
        })
      }
    })

    expect(buildMobileSessionTabSnapshots(splitState)[0]?.tabs).toMatchObject([
      { leafId: LEAF, title: 'agent pane' },
      { leafId: SECOND_LEAF, title: 'shell pane' }
    ])
  })
})

describe('buildMobileSessionTabSnapshots', () => {
  function launchDraftState(launchAgent: string, draft: object) {
    return singleTerminalState(
      { title: 'Terminal 1', launchAgent },
      {
        nativeChatLaunchDraftByTabId: {
          'term-1': { tabId: 'term-1', agent: 'claude', createdAt: 1, ...draft }
        }
      }
    )
  }

  it('publishes the native-chat launch draft on terminal surface tabs', () => {
    const state = launchDraftState('claude', { text: DRAFT_URL })

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toEqual([
      expect.objectContaining({
        type: 'terminal',
        parentTabId: 'term-1',
        launchDraft: DRAFT_URL,
        launchDraftCreatedAt: 1
      })
    ])
  })

  // The seed is keyed by tab id, which survives an agent switch. Desktop's consumer declines on
  // mismatch; publishing anyway would prefill the new agent's mobile chat with the old link.
  it.each([
    [
      'retracts a launch draft as soon as mobile resolves it',
      'claude',
      { text: 'issue link', resolved: true }
    ],
    [
      'withholds a launch draft seeded for a different agent than the tab runs',
      'codex',
      { text: DRAFT_URL }
    ]
  ])('%s', (_title, launchAgent, draft) => {
    const state = launchDraftState(launchAgent, draft)

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs[0]).not.toHaveProperty('launchDraft')
  })

  it('keeps agent identity and launch context off a plain sibling leaf', () => {
    const surface = registerMobileTestSurface({
      tabId: 'term-1',
      leafIds: [LEAF, SECOND_LEAF],
      activeLeafId: SECOND_LEAF,
      launchAgentLeafId: LEAF
    })
    try {
      const state = makeGraphState({
        tabsByWorktree: {
          'wt-1': [
            {
              id: 'term-1',
              title: 'Codex working',
              customTitle: null,
              launchAgent: 'codex',
              generatedTitle: 'Inspect the image',
              aiVaultTitle: {
                agent: 'codex',
                sessionId: 'session-1',
                title: '[Image #1] Inspect the image'
              }
            }
          ]
        },
        terminalLayoutsByTabId: { 'term-1': splitLayout([LEAF, SECOND_LEAF], SECOND_LEAF) },
        runtimePaneTitlesByTabId: { 'term-1': { 1: 'Codex working', 2: 'zsh' } },
        agentStatusByPaneKey: {
          [`term-1:${LEAF}`]: makeAgentStatusEntry({
            paneKey: `term-1:${LEAF}`,
            agentType: 'codex',
            terminalTitle: 'Codex working'
          })
        },
        nativeChatLaunchDraftByTabId: {
          'term-1': { tabId: 'term-1', agent: 'codex', text: 'inspect this image', createdAt: 1 }
        }
      })

      const tabs = buildMobileSessionTabSnapshots(state)[0]?.tabs ?? []
      const agentLeaf = tabs.find((tab) => tab.type === 'terminal' && tab.leafId === LEAF)
      const shellLeaf = tabs.find((tab) => tab.type === 'terminal' && tab.leafId === SECOND_LEAF)

      expect(agentLeaf).toMatchObject({
        title: 'Codex working',
        agentStatus: { agentType: 'codex' }
      })
      expect(shellLeaf).toMatchObject({ title: 'zsh' })
      expect(shellLeaf).not.toHaveProperty('agentStatus')
      expect(shellLeaf).not.toHaveProperty('launchAgent')
      expect(shellLeaf).not.toHaveProperty('launchDraft')
      expect(shellLeaf).not.toHaveProperty('quickCommandLabel')
    } finally {
      surface.unregister()
    }
  })

  it('re-engages tab-wide launch context after the owning leaf becomes the sole leaf', () => {
    const agentLeafId = '33333333-3333-4333-8333-333333333333'
    const shellLeafId = '44444444-4444-4444-8444-444444444444'
    const surface = registerMobileTestSurface({
      tabId: 'term-collapse',
      leafIds: [agentLeafId, shellLeafId],
      activeLeafId: shellLeafId,
      launchAgentLeafId: agentLeafId
    })
    try {
      surface.setTopology([agentLeafId], agentLeafId)
      const state = makeGraphState({
        tabsByWorktree: {
          'wt-1': [
            {
              id: 'term-collapse',
              title: 'Codex ready',
              customTitle: null,
              launchAgent: 'codex',
              aiVaultTitle: {
                agent: 'codex',
                sessionId: 'session-collapse',
                title: 'Inspect mobile routing'
              }
            }
          ]
        },
        terminalLayoutsByTabId: { 'term-collapse': leafLayout(agentLeafId) },
        nativeChatLaunchDraftByTabId: {
          'term-collapse': {
            tabId: 'term-collapse',
            agent: 'codex',
            text: 'inspect mobile routing',
            createdAt: 2
          }
        },
        runtimePaneTitlesByTabId: { 'term-collapse': { 1: 'Codex live title' } }
      })

      expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toEqual([
        expect.objectContaining({
          leafId: agentLeafId,
          title: 'Inspect mobile routing',
          launchAgent: 'codex',
          launchDraft: 'inspect mobile routing'
        })
      ])
    } finally {
      surface.unregister()
    }
  })

  it('keeps split-leaf ownership stable across reorder and active-leaf changes', () => {
    const agentLeafId = '55555555-5555-4555-8555-555555555555'
    const shellLeafId = '66666666-6666-4666-8666-666666666666'
    const surface = registerMobileTestSurface({
      tabId: 'term-reorder',
      leafIds: [agentLeafId, shellLeafId],
      activeLeafId: agentLeafId,
      launchAgentLeafId: agentLeafId
    })
    try {
      surface.setTopology([shellLeafId, agentLeafId], shellLeafId)
      const state = makeGraphState({
        activeTabId: 'term-reorder',
        tabsByWorktree: {
          'wt-1': [
            {
              id: 'term-reorder',
              title: '[Image #1] Wrong scope',
              customTitle: null,
              launchAgent: 'codex'
            }
          ]
        },
        terminalLayoutsByTabId: {
          'term-reorder': splitLayout([shellLeafId, agentLeafId], shellLeafId)
        },
        runtimePaneTitlesByTabId: { 'term-reorder': { 1: 'Codex working', 2: 'fish' } },
        agentStatusByPaneKey: {
          [`term-reorder:${agentLeafId}`]: makeAgentStatusEntry({
            paneKey: `term-reorder:${agentLeafId}`,
            terminalTitle: 'Codex working'
          })
        }
      })

      const tabs = buildMobileSessionTabSnapshots(state)[0]?.tabs ?? []
      expect(tabs).toMatchObject([
        { leafId: shellLeafId, title: 'fish', isActive: true },
        { leafId: agentLeafId, title: 'Codex working', isActive: false }
      ])
      expect(tabs[0]).not.toHaveProperty('agentStatus')
      expect(tabs[1]).toHaveProperty('agentStatus.agentType', 'codex')
    } finally {
      surface.unregister()
    }
  })

  it('preserves single-leaf tab-wide identity while provider status is arriving', () => {
    const leafId = '77777777-7777-4777-8777-777777777777'
    const state = makeGraphState({
      tabsByWorktree: {
        'wt-1': [
          {
            id: 'term-pending-status',
            title: 'Codex ready',
            customTitle: null,
            launchAgent: 'codex',
            generatedTitle: 'Prepare the release'
          }
        ]
      },
      terminalLayoutsByTabId: { 'term-pending-status': leafLayout(leafId) },
      settings: { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: true },
      agentStatusByPaneKey: {}
    })

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toEqual([
      expect.objectContaining({ leafId, title: 'Prepare the release', launchAgent: 'codex' })
    ])
  })

  /** `term-1` in the legacy tab bar, with the store's settings and extra slices. */
  function barState(tab: object, overrides: Parameters<typeof makeGraphState>[0] = {}) {
    return singleTerminalState(
      { customTitle: null, ptyId: 'pty-1', ...tab },
      { tabBarOrderByWorktree: { 'wt-1': ['term-1'] }, ...overrides }
    )
  }

  const paneKey = `term-1:${LEAF}`

  it('publishes terminal pane agent status', () => {
    const state = barState(
      { title: 'codex [working]' },
      { agentStatusByPaneKey: { [paneKey]: makeAgentStatusEntry({ paneKey }) } }
    )

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toMatchObject([
      {
        type: 'terminal',
        id: `term-1::${LEAF}`,
        agentStatus: { state: 'working', prompt: 'fix parity', agentType: 'codex', paneKey }
      }
    ])
  })

  it('does not publish terminal pane agent status for the Claude agents screen behind a custom title', () => {
    const state = barState(
      { title: 'claude agents', customTitle: 'Pinned' },
      {
        agentStatusByPaneKey: {
          [paneKey]: makeAgentStatusEntry({
            paneKey,
            prompt: 'stale task',
            agentType: 'claude',
            terminalTitle: 'claude working'
          })
        }
      }
    )

    const [tab] = buildMobileSessionTabSnapshots(state)[0]?.tabs ?? []

    expect(tab).toMatchObject({ type: 'terminal', id: `term-1::${LEAF}`, title: 'Pinned' })
    expect(tab).not.toHaveProperty('agentStatus')
  })

  it('publishes generated terminal titles to mobile snapshots only when enabled', () => {
    const base = barState(
      { title: 'Codex working', generatedTitle: 'Fix remote tabs' },
      { settings: { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false } }
    )

    expect(buildMobileSessionTabSnapshots(base)[0]?.tabs[0]).toMatchObject({
      type: 'terminal',
      title: 'Codex working'
    })
    expect(
      buildMobileSessionTabSnapshots({
        ...base,
        settings: { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: true }
      })[0]?.tabs[0]
    ).toMatchObject({ type: 'terminal', title: 'Fix remote tabs' })
  })

  it('publishes quick command labels to mobile snapshots before generated titles', () => {
    const state = barState(
      { title: 'pnpm test', quickCommandLabel: 'Run tests', generatedTitle: 'Generated title' },
      { settings: { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: true } }
    )

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs[0]).toMatchObject({
      type: 'terminal',
      title: 'Run tests',
      quickCommandLabel: 'Run tests'
    })
  })

  it('publishes the desktop-resolved terminal theme for mobile terminal tabs', () => {
    const state = barState(
      { title: 'Terminal' },
      {
        settings: {
          ...getDefaultSettings('/tmp'),
          theme: 'light',
          terminalUseSeparateLightTheme: true,
          terminalColorOverrides: {
            background: '#f8f8f8',
            foreground: '#101010',
            cursor: '#202020'
          },
          terminalBackgroundOpacity: 0.8,
          terminalCursorOpacity: 0.5
        }
      }
    )

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toMatchObject([
      {
        type: 'terminal',
        terminalTheme: {
          mode: 'light',
          theme: {
            background: 'rgba(248, 248, 248, 0.8)',
            foreground: '#101010',
            cursor: 'rgba(32, 32, 32, 0.5)'
          }
        }
      }
    ])
  })

  it('uses the explicit system appearance for mobile terminal theme snapshots', () => {
    const state = barState(
      { title: 'Terminal' },
      {
        settings: {
          ...getDefaultSettings('/tmp'),
          theme: 'system',
          terminalUseSeparateLightTheme: true
        }
      }
    )

    expect(buildMobileSessionTabSnapshots(state, false)[0]?.tabs).toMatchObject([
      { type: 'terminal', terminalTheme: { mode: 'light' } }
    ])
    expect(buildMobileSessionTabSnapshots(state, true)[0]?.tabs).toMatchObject([
      { type: 'terminal', terminalTheme: { mode: 'dark' } }
    ])
  })
})
