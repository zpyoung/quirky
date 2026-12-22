import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canSkipRuntimeMobileSessionSyncKeyBuild,
  getRuntimeMobileSessionSyncKey,
  runtimeMobileSessionSyncKeysEqual
} from './sync-runtime-graph/sync-key'
import { buildRuntimeMobileAgentStatusProjectionForTests } from './sync-runtime-graph/agent-status-projection'
import { buildMobileSessionTabSnapshots } from './sync-runtime-graph/mobile-session-snapshots'
import {
  leafLayout,
  leftRightGroupSplit,
  makeAgentStatusEntry,
  makeGraphState,
  openFile,
  splitLayout
} from './sync-runtime-graph-test-harness'
import { getDefaultSettings } from '../../../shared/constants'
import type { AppState } from '../store/types'

type StateSlices = Parameters<typeof makeGraphState>[0]
type RuntimeMobileSessionSyncKey = ReturnType<typeof getRuntimeMobileSessionSyncKey>

const PANE_KEY = 'term-1:11111111-1111-4111-8111-111111111111'
const DRAFT_URL = 'https://github.com/o/r/issues/12'
const README = openFile('README.md', { language: 'markdown' })

/** Keys of two states that share every collection except the ones each side overrides. */
function keysFor(shared: StateSlices, before: StateSlices, after: StateSlices) {
  const base = makeGraphState(shared)
  return [before, after].map((slices) =>
    getRuntimeMobileSessionSyncKey(makeGraphState({ ...base, ...slices }))
  ) as [RuntimeMobileSessionSyncKey, RuntimeMobileSessionSyncKey]
}

// Why: the comparator checks the layout, title, group, tab, file and draft collections by
// reference, and `makeState` allocates fresh ones per call. Spread one base state into both
// sides so a single field is the only difference.
function sharedSlices(): AppState {
  return makeGraphState()
}

function tabs(...entries: object[]): StateSlices {
  return { tabsByWorktree: { 'wt-1': entries } }
}

function statusSlices(entry: object, agentStatusEpoch = 1): StateSlices {
  return {
    agentStatusByPaneKey: {
      [PANE_KEY]: makeAgentStatusEntry({ paneKey: PANE_KEY, ...entry })
    },
    agentStatusEpoch
  }
}

const launchDraft = { tabId: 'term-1', agent: 'claude' as const, text: DRAFT_URL, createdAt: 1 }

describe('getRuntimeMobileSessionSyncKey', () => {
  it('includes assistant preview provenance in the mobile status projection', () => {
    const base = makeAgentStatusEntry({
      paneKey: PANE_KEY,
      lastAssistantMessage: 'tool output'
    })
    const flagged = { ...base, lastAssistantMessageIsToolOutput: true }

    expect(buildRuntimeMobileAgentStatusProjectionForTests({ [PANE_KEY]: base })).not.toBe(
      buildRuntimeMobileAgentStatusProjectionForTests({ [PANE_KEY]: flagged })
    )
  })

  it('changes when mobile markdown tab state changes', () => {
    const base = makeGraphState({ openFiles: [README] })

    const cleanKey = getRuntimeMobileSessionSyncKey(base)
    const dirtyKey = getRuntimeMobileSessionSyncKey(
      makeGraphState({
        ...base,
        openFiles: [{ ...README, isDirty: true }],
        editorDrafts: { [README.id]: '# draft' }
      })
    )
    const activatedKey = getRuntimeMobileSessionSyncKey(
      makeGraphState({ ...base, activeFileId: README.id })
    )

    expect(runtimeMobileSessionSyncKeysEqual(cleanKey, dirtyKey)).toBe(false)
    expect(runtimeMobileSessionSyncKeysEqual(cleanKey, activatedKey)).toBe(false)
  })

  const baseTab = { id: 'term-1', title: 'Codex working', customTitle: null, ptyId: 'pty-1' }
  const testTab = { ...baseTab, title: 'pnpm test' }

  it.each([
    [
      'changes when generated terminal title metadata changes',
      tabs(baseTab),
      tabs({ ...baseTab, generatedTitle: 'Fix remote tabs' })
    ],
    [
      'changes when quick command terminal label metadata changes',
      tabs(testTab),
      tabs({ ...testTab, quickCommandLabel: 'Run tests' })
    ],
    [
      'changes when generated terminal titles are toggled',
      {
        ...tabs({ ...baseTab, generatedTitle: 'Fix remote tabs' }),
        settings: { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }
      },
      { settings: { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: true } }
    ]
  ])('%s', (_title, initial: StateSlices, change: StateSlices) => {
    const base = makeGraphState(initial)
    const before = getRuntimeMobileSessionSyncKey(base)
    const after = getRuntimeMobileSessionSyncKey(
      makeGraphState({ ...base, ...change }),
      base,
      before
    )

    expect(runtimeMobileSessionSyncKeysEqual(before, after)).toBe(false)
  })

  const plainTab = { id: 'term-1', title: 'Terminal 1', customTitle: null }

  it.each([
    [
      'changes when legacy tab bar order changes',
      { tabBarOrderByWorktree: { 'wt-1': ['term-1', README.id] } },
      { tabBarOrderByWorktree: { 'wt-1': [README.id, 'term-1'] } }
    ],
    [
      'changes when terminal split-pane layout changes',
      { terminalLayoutsByTabId: { 'term-1': leafLayout('pane:1') } },
      { terminalLayoutsByTabId: { 'term-1': splitLayout(['pane:1', 'pane:2'], 'pane:2') } }
    ],
    [
      'changes when tabsByWorktree title shape changes even if other maps are reference-stable',
      tabs(plainTab),
      tabs({ ...plainTab, title: 'Terminal 1 (renamed)' })
    ],
    [
      'changes when a terminal tab launch agent changes',
      tabs(plainTab),
      tabs({ ...plainTab, launchAgent: 'codex' })
    ],
    [
      'changes when a native-chat launch draft is seeded or cleared',
      { nativeChatLaunchDraftByTabId: {} },
      { nativeChatLaunchDraftByTabId: { 'term-1': launchDraft } }
    ],
    [
      'changes when explicit agent status epoch changes',
      { agentStatusByPaneKey: {}, agentStatusEpoch: 0 },
      { agentStatusByPaneKey: {}, agentStatusEpoch: 1 }
    ],
    [
      'changes for same-state agent detail updates with the same epoch',
      statusSlices({ prompt: 'fix parity' }),
      statusSlices({ prompt: 'continue parity' })
    ],
    [
      'changes for timestamp-only agent heartbeats in a later freshness bucket',
      statusSlices({ updatedAt: 30_000_000 }),
      statusSlices({ updatedAt: 30_030_000 })
    ]
  ])('%s', (_title, initial: StateSlices, change: StateSlices) => {
    const [before, after] = keysFor(sharedSlices(), initial, change)

    expect(runtimeMobileSessionSyncKeysEqual(before, after)).toBe(false)
  })

  it('coalesces timestamp-only agent heartbeats inside the same freshness bucket', () => {
    const [before, after] = keysFor(
      sharedSlices(),
      statusSlices({ updatedAt: 30_000_000 }),
      statusSlices({ updatedAt: 30_001_000 })
    )

    expect(runtimeMobileSessionSyncKeysEqual(before, after)).toBe(true)
  })

  // The large tab maps are compared by reference so the equality check stays constant-time with
  // hundreds of accumulated tabs. See docs/agent-working-pane-typing-lag.md.
  it('reports equal when underlying state is reference-stable', () => {
    // Two distinct states, so a deep-equal comparator cannot pass by being handed one object.
    const shared = makeGraphState({
      ...tabs(plainTab),
      terminalLayoutsByTabId: { 'term-1': leafLayout('pane:1') },
      runtimePaneTitlesByTabId: { 'term-1': { 1: 'pane title' } }
    })
    const [before, after] = keysFor(shared, {}, {})

    expect(runtimeMobileSessionSyncKeysEqual(before, after)).toBe(true)
  })

  // Why: a "fix" that swaps `===` for deep equality on the large maps would silently regress the
  // performance optimization without breaking any other test.
  it('reports not equal when reference-equal-by-content but reference-different maps are passed', () => {
    const mapA = { 'term-1': leafLayout('pane:1') }
    const [before, after] = keysFor(
      sharedSlices(),
      { terminalLayoutsByTabId: mapA },
      { terminalLayoutsByTabId: { ...mapA } }
    )

    expect(runtimeMobileSessionSyncKeysEqual(before, after)).toBe(false)
  })

  // The key is never even built when this gate skips, so the draft-aware key case above cannot
  // catch a regression here.
  it.each([
    [
      'does not skip the App subscriber gate when a launch draft is seeded',
      { nativeChatLaunchDraftByTabId: {} },
      { nativeChatLaunchDraftByTabId: { 'term-1': launchDraft } }
    ],
    [
      'does not skip the App subscriber gate for same-epoch agent detail updates',
      statusSlices({ prompt: 'fix parity' }),
      statusSlices({ prompt: 'continue parity' })
    ]
  ])('%s', (_title, initial: StateSlices, change: StateSlices) => {
    const shared = sharedSlices()
    const before = makeGraphState({ ...shared, ...initial })
    const after = makeGraphState({ ...shared, ...change })

    expect(canSkipRuntimeMobileSessionSyncKeyBuild(after, before)).toBe(false)
  })

  it('changes and does not skip when a folder workspace is removed', () => {
    const shared = sharedSlices()
    const before = makeGraphState({ ...shared, folderWorkspaces: [{ id: 'folder-1' }] })
    const after = makeGraphState({ ...shared, folderWorkspaces: [] })

    expect(canSkipRuntimeMobileSessionSyncKeyBuild(after, before)).toBe(false)
    expect(
      runtimeMobileSessionSyncKeysEqual(
        getRuntimeMobileSessionSyncKey(before),
        getRuntimeMobileSessionSyncKey(after)
      )
    ).toBe(false)
  })

  it('skips the App subscriber gate when sync inputs keep the same references', () => {
    const shared = sharedSlices()

    expect(
      canSkipRuntimeMobileSessionSyncKeyBuild(makeGraphState(shared), makeGraphState(shared))
    ).toBe(true)
  })

  it('changes and does not skip when terminal theme settings change', () => {
    const shared = sharedSlices()
    const settings = {
      ...getDefaultSettings('/tmp'),
      theme: 'dark' as const,
      terminalColorOverrides: { foreground: '#eeeeee' }
    }
    const before = makeGraphState({ ...shared, settings })
    const beforeKey = getRuntimeMobileSessionSyncKey(before)
    const after = makeGraphState({
      ...shared,
      settings: { ...settings, terminalColorOverrides: { foreground: '#111111' } }
    })
    const afterKey = getRuntimeMobileSessionSyncKey(after, before, beforeKey)

    expect(canSkipRuntimeMobileSessionSyncKeyBuild(after, before)).toBe(false)
    expect(runtimeMobileSessionSyncKeysEqual(beforeKey, afterKey)).toBe(false)
  })

  it('changes and does not skip when system terminal appearance changes', () => {
    const shared = sharedSlices()
    const settings = {
      ...getDefaultSettings('/tmp'),
      theme: 'system' as const,
      terminalUseSeparateLightTheme: true
    }
    const before = makeGraphState({ ...shared, settings })
    const beforeKey = getRuntimeMobileSessionSyncKey(before, undefined, undefined, false)
    const after = makeGraphState({ ...shared, settings })
    const afterKey = getRuntimeMobileSessionSyncKey(after, before, beforeKey, true)

    expect(canSkipRuntimeMobileSessionSyncKeyBuild(after, before, true, false)).toBe(false)
    expect(beforeKey.systemPrefersDark).toBe(false)
    expect(afterKey.systemPrefersDark).toBe(true)
    expect(afterKey.terminalThemeProjection).not.toBe(beforeKey.terminalThemeProjection)
    expect(runtimeMobileSessionSyncKeysEqual(beforeKey, afterKey)).toBe(false)
  })

  it('changes when only tab group split ratios change', () => {
    const base = makeGraphState({
      layoutByWorktree: { 'wt-1': leftRightGroupSplit({ ratio: 0.5 }) }
    })
    const baseKey = getRuntimeMobileSessionSyncKey(base)
    const resized = makeGraphState({
      ...base,
      layoutByWorktree: { 'wt-1': leftRightGroupSplit({ ratio: 0.65 }) }
    })
    const resizedKey = getRuntimeMobileSessionSyncKey(resized, base, baseKey)

    expect(runtimeMobileSessionSyncKeysEqual(baseKey, resizedKey)).toBe(false)
  })
})

describe('runtime mobile session sync key projection reuse', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const working = { id: 'term-1', title: 'Codex working', customTitle: null }
  const spinner = { ...working, title: 'Codex spinner frame' }
  const paneTitles = (title: string): StateSlices => ({
    runtimePaneTitlesByTabId: { 'term-1': { 1: title } }
  })
  const editing: StateSlices = { openFiles: [README], editorDrafts: { [README.id]: '# draft' } }

  function nextKey(initial: StateSlices, change: StateSlices) {
    const base = makeGraphState(initial)
    const baseKey = getRuntimeMobileSessionSyncKey(base)
    const next = makeGraphState({ ...base, ...change })
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    stringifySpy.mockClear()
    const key = getRuntimeMobileSessionSyncKey(next, base, baseKey)
    return { baseKey, key, stringifySpy }
  }

  function expectSameProjections(
    key: RuntimeMobileSessionSyncKey,
    baseKey: RuntimeMobileSessionSyncKey
  ): void {
    expect(key.tabsProjection).toBe(baseKey.tabsProjection)
    expect(key.openFilesProjection).toBe(baseKey.openFilesProjection)
    expect(key.editorDraftsProjection).toBe(baseKey.editorDraftsProjection)
    expect(runtimeMobileSessionSyncKeysEqual(baseKey, key)).toBe(false)
  }

  it('reuses serialized projections when only runtime pane titles change', () => {
    const { baseKey, key, stringifySpy } = nextKey(
      { ...tabs(working), ...paneTitles('Codex working'), ...editing },
      paneTitles('Codex spinner frame')
    )

    expect(stringifySpy).not.toHaveBeenCalled()
    expectSameProjections(key, baseKey)
  })

  it('only rebuilds the tab projection when a terminal tab title changes', () => {
    const { baseKey, key, stringifySpy } = nextKey({ ...tabs(working), ...editing }, tabs(spinner))

    expect(stringifySpy).toHaveBeenCalledTimes(1)
    expect(key.tabsProjection).not.toBe(baseKey.tabsProjection)
    expect(key.openFilesProjection).toBe(baseKey.openFilesProjection)
    expect(key.editorDraftsProjection).toBe(baseKey.editorDraftsProjection)
    expect(runtimeMobileSessionSyncKeysEqual(baseKey, key)).toBe(false)
  })

  it('does not rebuild serialized projections when only activeTabId changes', () => {
    const { baseKey, key, stringifySpy } = nextKey(tabs(working), { activeTabId: 'term-1' })

    expect(stringifySpy).not.toHaveBeenCalled()
    expectSameProjections(key, baseKey)
  })

  it('reuses unchanged worktree tab projections when one worktree title changes', () => {
    const unchangedTitle = vi.fn(() => 'Unchanged agent')
    const unchangedTab = {
      id: 'term-unchanged',
      customTitle: null,
      get title() {
        return unchangedTitle()
      }
    }
    const base = makeGraphState({
      tabsByWorktree: { 'wt-1': [working], 'wt-2': [unchangedTab] }
    })
    const baseKey = getRuntimeMobileSessionSyncKey(base)
    expect(unchangedTitle).toHaveBeenCalled()
    unchangedTitle.mockClear()

    const titleTick = makeGraphState({
      ...base,
      tabsByWorktree: { ...base.tabsByWorktree, 'wt-1': [spinner] }
    })
    const titleTickKey = getRuntimeMobileSessionSyncKey(titleTick, base, baseKey)

    expect(unchangedTitle).not.toHaveBeenCalled()
    expect(titleTickKey.tabsProjection).not.toBe(baseKey.tabsProjection)
    expect(runtimeMobileSessionSyncKeysEqual(baseKey, titleTickKey)).toBe(false)
  })
})

describe('mobile session snapshot reuse', () => {
  const terminal = (id: string, title: string) => ({ id, title, customTitle: null })

  it('reuses draft document versions when only runtime pane titles change', () => {
    const draftSpy = vi.fn(() => 120)
    const base = makeGraphState({
      tabsByWorktree: { 'wt-1': [terminal('term-1', 'Codex working')] },
      tabBarOrderByWorktree: { 'wt-1': ['term-1', README.id] },
      runtimePaneTitlesByTabId: { 'term-1': { 1: 'Codex working' } },
      openFiles: [README],
      editorDrafts: { [README.id]: { length: 1, charCodeAt: draftSpy } },
      activeFileId: README.id
    })

    buildMobileSessionTabSnapshots(base)
    expect(draftSpy).toHaveBeenCalled()
    draftSpy.mockClear()

    buildMobileSessionTabSnapshots(
      makeGraphState({
        ...base,
        runtimePaneTitlesByTabId: { 'term-1': { 1: 'Codex spinner frame' } }
      })
    )

    expect(draftSpy).not.toHaveBeenCalled()
  })

  it('keeps (publicationEpoch, snapshotVersion) stable for byte-identical worktree content', () => {
    const state = makeGraphState({
      tabsByWorktree: { 'wt-stable': [terminal('term-1', 'Codex working')] },
      terminalLayoutsByTabId: {
        'term-1': leafLayout('11111111-1111-4111-8111-111111111111')
      }
    })

    const first = buildMobileSessionTabSnapshots(state)[0]
    const second = buildMobileSessionTabSnapshots(state)[0]

    // Why: main gates per-worktree mobile fanout on this pair; a no-op rebuild
    // must not mint a fresh version or every graph sync fans out every worktree.
    expect(second?.publicationEpoch).toBe(first?.publicationEpoch)
    expect(second?.snapshotVersion).toBe(first?.snapshotVersion)
  })

  it('bumps only the changed worktree version when a sibling stays byte-identical', () => {
    const build = (title: string) =>
      new Map(
        buildMobileSessionTabSnapshots(
          makeGraphState({
            tabsByWorktree: {
              'wt-changed': [terminal('term-a', title)],
              'wt-stable-sibling': [terminal('term-b', 'Idle agent')]
            },
            terminalLayoutsByTabId: {
              'term-a': leafLayout('22222222-2222-4222-8222-222222222222'),
              'term-b': leafLayout('33333333-3333-4333-8333-333333333333')
            }
          })
        ).map((snapshot) => [snapshot.worktree, snapshot])
      )

    const before = build('Codex working')
    const after = build('Codex done')

    expect(after.get('wt-changed')?.snapshotVersion).toBeGreaterThan(
      before.get('wt-changed')?.snapshotVersion ?? Number.POSITIVE_INFINITY
    )
    expect(after.get('wt-stable-sibling')?.snapshotVersion).toBe(
      before.get('wt-stable-sibling')?.snapshotVersion
    )
  })
})
