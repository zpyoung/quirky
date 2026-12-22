import { describe, expect, it } from 'vitest'
import type { Tab } from '../../../shared/tab-types'
import { buildMobileSessionTabSnapshots } from './sync-runtime-graph/mobile-session-snapshots'
import {
  browserPage,
  browserWorkspace,
  leftRightGroupSplit,
  makeGraphState,
  openFile,
  tabGroup,
  unifiedTab
} from './sync-runtime-graph-test-harness'
import type { AppState } from '../store/types'

const APP = openFile('src/app.ts')
const APP_DIFF_ID = 'wt-1::diff::unstaged::src/app.ts'
const APP_DIFF = { ...APP, id: APP_DIFF_ID, mode: 'diff', diffSource: 'unstaged' }
const BRANCH_DIFF_ID = 'wt-1::all-diffs::branch::main'

function combinedDiff(id: string, label: string, diffSource: string) {
  return {
    ...openFile(label, { id, filePath: '/repo', language: 'plaintext' }),
    mode: 'diff',
    diffSource
  }
}

function group(id: string, activeTabId: string, tabOrder: string[], recentTabIds = tabOrder) {
  return tabGroup(id, activeTabId, tabOrder, recentTabIds)
}

function firstSnapshot(overrides: Parameters<typeof makeGraphState>[0]) {
  return buildMobileSessionTabSnapshots(makeGraphState(overrides))[0]
}

function collectLayoutGroupIds(node: unknown, into: string[] = []): string[] {
  if (!node || typeof node !== 'object') {
    return into
  }
  const candidate = node as { type?: string; groupId?: string; first?: unknown; second?: unknown }
  if (candidate.type === 'leaf' && candidate.groupId) {
    into.push(candidate.groupId)
    return into
  }
  collectLayoutGroupIds(candidate.first, into)
  collectLayoutGroupIds(candidate.second, into)
  return into
}

describe('buildMobileSessionTabSnapshots', () => {
  it('preserves source-control diff metadata for mobile file tabs', () => {
    const snapshot = firstSnapshot({
      tabBarOrderByWorktree: { 'wt-1': [APP_DIFF_ID] },
      openFiles: [APP_DIFF]
    })

    expect(snapshot?.tabs).toMatchObject([
      {
        type: 'file',
        id: APP_DIFF_ID,
        mode: 'diff',
        diffSource: 'unstaged',
        relativePath: 'src/app.ts'
      }
    ])
  })

  it('omits unsupported branch and commit diff metadata from mobile file tabs', () => {
    const diffId = 'wt-1::diff::branch::src/app.ts'
    const tab = firstSnapshot({
      tabBarOrderByWorktree: { 'wt-1': [diffId] },
      openFiles: [{ ...APP_DIFF, id: diffId, diffSource: 'branch' }]
    })?.tabs[0]

    expect(tab).toMatchObject({ type: 'file', mode: 'diff', relativePath: 'src/app.ts' })
    expect(tab).not.toHaveProperty('diffSource')
  })

  it.each([
    ['combined-branch', BRANCH_DIFF_ID, 'Branch Changes (main)'],
    ['combined-commit', 'wt-1::all-diffs::commit::abc123', 'Commit abc123'],
    ['combined-all', 'wt-1::all-diffs::uncommitted', 'All Changes'],
    ['combined-uncommitted', 'wt-1::all-diffs::uncommitted::unstaged', 'Changes']
  ] as const)('omits unsupported %s diff tabs from mobile file snapshots', (source, id, label) => {
    const snapshot = firstSnapshot({
      tabBarOrderByWorktree: { 'wt-1': [id] },
      activeFileId: id,
      activeFileIdByWorktree: { 'wt-1': id },
      activeTabType: 'editor',
      activeTabTypeByWorktree: { 'wt-1': 'editor' },
      openFiles: [combinedDiff(id, label, source)]
    })

    expect(snapshot?.tabs).toEqual([])
    expect(snapshot?.activeTabId).toBeNull()
    expect(snapshot?.activeTabType).toBeNull()
  })

  const DOC_ID = 'browser-doc'
  const URL_ID = 'browser-url'
  const browserTabsByWorktree = {
    'wt-1': [
      browserWorkspace(DOC_ID, 'data:text/html,', 'report.html', {
        activePageId: 'page-doc',
        pageIds: ['page-doc'],
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: 'wt-1',
          filePath: '/repo/docs/report.html'
        }
      }),
      browserWorkspace(URL_ID, 'https://example.com/', 'Example', {
        activePageId: 'page-url',
        pageIds: ['page-url'],
        createdAt: 2
      })
    ]
  }

  // Why held back: a workspace document is served to one desktop guest through a grant no mobile
  // client holds, and the wire has no tab kind for it — an old client would take it for an ordinary
  // browser tab and offer navigation for a page that has no URL.
  it('omits a browser tab located by a workspace document from mobile snapshots', () => {
    const snapshot = firstSnapshot({
      tabBarOrderByWorktree: { 'wt-1': [DOC_ID, URL_ID] },
      browserTabsByWorktree
    })

    // The presence half: the ordinary browser tab beside it does publish, so a filter that dropped
    // every browser tab — or a publisher that had stopped emitting them — fails here rather than
    // passing on an empty list.
    expect(snapshot?.tabs).toMatchObject([{ type: 'browser', browserWorkspaceId: URL_ID }])
  })

  // Why the same claim is driven again through tab groups: the test above takes the legacy nav
  // order, where the only thing that has to hold the document back is the per-tab guard. With
  // groups the projection runs first and publishes group metadata of its own, so a document reaching
  // it leaves a group whose tabOrder and activeTabId name a tab the phone is never sent.
  it('keeps a workspace document out of published tab groups as well as the tab list', () => {
    const snapshot = firstSnapshot({
      // The document's group is the active one: if it survived anywhere, this is where it shows.
      activeGroupIdByWorktree: { 'wt-1': 'group-left' },
      groupsByWorktree: {
        'wt-1': [
          group('group-left', 'unified-doc', ['unified-doc']),
          group('group-right', 'unified-url', ['unified-url'])
        ]
      },
      layoutByWorktree: { 'wt-1': leftRightGroupSplit() },
      unifiedTabsByWorktree: {
        'wt-1': [
          unifiedTab('unified-doc', 'browser', DOC_ID, 'report.html', 'group-left'),
          unifiedTab('unified-url', 'browser', URL_ID, 'Example', 'group-right')
        ]
      },
      browserTabsByWorktree
    })

    // The presence half: the grouped URL tab beside it does publish, so a projection that had
    // stopped emitting browser tabs — or groups — fails here rather than passing on emptiness.
    expect(snapshot?.tabs).toMatchObject([{ type: 'browser', browserWorkspaceId: URL_ID }])
    expect(snapshot?.tabGroups).toMatchObject([{ id: 'group-right', tabOrder: ['unified-url'] }])
    // Mechanical rather than by name: nothing a group points at may be missing from the tab list,
    // whatever the reason it was held back.
    const publishedTabIds = new Set(snapshot?.tabs.map((tab) => tab.id) ?? [])
    for (const group of snapshot?.tabGroups ?? []) {
      expect(group.tabOrder.filter((tabId) => !publishedTabIds.has(tabId))).toEqual([])
      expect((group.recentTabIds ?? []).filter((tabId) => !publishedTabIds.has(tabId))).toEqual([])
      expect(group.activeTabId === null || publishedTabIds.has(group.activeTabId)).toBe(true)
    }
    expect(snapshot?.activeTabId === null || publishedTabIds.has(snapshot.activeTabId)).toBe(true)
    // What the reader would actually see go wrong: a group held back has to leave the layout tree
    // with it, or the phone renders a split whose pane can never have anything in it.
    expect(collectLayoutGroupIds(snapshot?.tabGroupLayout)).toEqual(['group-right'])
  })

  it('does not recover unsupported combined diff tabs through split-group fallback', () => {
    const snapshot = firstSnapshot({
      activeGroupIdByWorktree: { 'wt-1': 'group-right' },
      groupsByWorktree: { 'wt-1': [group('group-right', 'combined-tab-right', [])] },
      unifiedTabsByWorktree: {
        'wt-1': [
          unifiedTab(
            'combined-tab-right',
            'diff',
            BRANCH_DIFF_ID,
            'Branch Changes (main)',
            'group-right'
          )
        ]
      },
      openFiles: [combinedDiff(BRANCH_DIFF_ID, 'Branch Changes (main)', 'combined-branch')]
    })

    expect(snapshot?.tabs).toEqual([])
    expect(snapshot?.tabGroups).toBeUndefined()
  })

  it('publishes a missing non-markdown editor with its unified tab id and split group', () => {
    const url = 'https://example.test'
    const snapshot = firstSnapshot({
      activeGroupIdByWorktree: { 'wt-1': 'group-left' },
      groupsByWorktree: {
        'wt-1': [
          group('group-left', 'browser-tab-1', ['browser-tab-1']),
          group('group-right', 'editor-tab-1', [])
        ]
      },
      layoutByWorktree: { 'wt-1': leftRightGroupSplit() },
      unifiedTabsByWorktree: {
        'wt-1': [
          unifiedTab('browser-tab-1', 'browser', 'browser-1', 'Docs', 'group-left'),
          unifiedTab('editor-tab-1', 'editor', APP.id, 'app.ts', 'group-right')
        ]
      },
      browserTabsByWorktree: { 'wt-1': [browserWorkspace('browser-1', url, 'Docs')] },
      browserPagesByWorkspace: { 'browser-1': [browserPage('browser-1', url, 'Docs')] },
      openFiles: [APP]
    })

    expect(snapshot?.tabs.map((tab) => tab.id)).toEqual(['browser-tab-1', 'editor-tab-1'])
    expect(snapshot?.tabs.at(-1)).toMatchObject({
      type: 'file',
      id: 'editor-tab-1',
      relativePath: 'src/app.ts',
      isActive: false
    })
    expect(snapshot?.activeTabId).toBe('browser-tab-1')
    expect(snapshot?.tabGroups).toEqual([
      group('group-left', 'browser-tab-1', ['browser-tab-1']),
      group('group-right', 'editor-tab-1', ['editor-tab-1'], [])
    ])
    expect(snapshot?.tabGroupLayout).toEqual(leftRightGroupSplit())
  })

  it('does not conflate same-path edit and diff editor tabs in the fallback', () => {
    const snapshot = firstSnapshot({
      activeGroupIdByWorktree: { 'wt-1': 'group-1' },
      groupsByWorktree: { 'wt-1': [group('group-1', 'editor-tab-1', ['editor-tab-1'])] },
      unifiedTabsByWorktree: {
        'wt-1': [unifiedTab('editor-tab-1', 'editor', APP.id, 'app.ts')]
      },
      openFiles: [APP, APP_DIFF]
    })

    expect(snapshot?.tabs).toMatchObject([
      { type: 'file', id: 'editor-tab-1', mode: 'edit', relativePath: 'src/app.ts' },
      {
        type: 'file',
        id: APP_DIFF_ID,
        mode: 'diff',
        diffSource: 'unstaged',
        relativePath: 'src/app.ts'
      }
    ])
    expect(snapshot?.tabGroups).toEqual([
      group('group-1', 'editor-tab-1', ['editor-tab-1', APP_DIFF_ID], ['editor-tab-1'])
    ])
  })

  it('recovers a duplicate split editor tab for an already-emitted file id', () => {
    const snapshot = firstSnapshot({
      activeGroupIdByWorktree: { 'wt-1': 'group-left' },
      groupsByWorktree: {
        'wt-1': [
          group('group-left', 'editor-left', ['editor-left']),
          group('group-right', 'editor-right', [])
        ]
      },
      layoutByWorktree: { 'wt-1': leftRightGroupSplit() },
      unifiedTabsByWorktree: {
        'wt-1': [
          unifiedTab('editor-left', 'editor', APP.id, 'app.ts', 'group-left'),
          unifiedTab('editor-right', 'editor', APP.id, 'app.ts', 'group-right')
        ]
      },
      openFiles: [APP]
    })

    expect(snapshot?.tabs).toMatchObject([
      { type: 'file', id: 'editor-left', relativePath: 'src/app.ts' },
      { type: 'file', id: 'editor-right', relativePath: 'src/app.ts' }
    ])
    expect(snapshot?.tabGroups).toEqual([
      group('group-left', 'editor-left', ['editor-left']),
      group('group-right', 'editor-right', ['editor-right'], [])
    ])
    expect(snapshot?.tabGroupLayout).toEqual(leftRightGroupSplit())
  })

  it('uses unified editor ids in legacy no-group order without duplicating file ids', () => {
    const snapshot = firstSnapshot({
      tabBarOrderByWorktree: { 'wt-1': [APP.id] },
      unifiedTabsByWorktree: {
        'wt-1': [unifiedTab('editor-tab-1', 'editor', APP.id, 'app.ts')]
      },
      openFiles: [APP]
    })

    expect(snapshot?.tabs).toMatchObject([
      { type: 'file', id: 'editor-tab-1', relativePath: 'src/app.ts' }
    ])
    expect(snapshot?.tabs).toHaveLength(1)
  })

  it('recovers a missing diff unified tab in its split group', () => {
    const snapshot = firstSnapshot({
      activeGroupIdByWorktree: { 'wt-1': 'group-left' },
      groupsByWorktree: {
        'wt-1': [
          group('group-left', 'terminal-left', []),
          group('group-right', 'diff-tab-right', [])
        ]
      },
      layoutByWorktree: { 'wt-1': leftRightGroupSplit() },
      unifiedTabsByWorktree: {
        'wt-1': [unifiedTab('diff-tab-right', 'diff', APP_DIFF_ID, 'app.ts', 'group-right')]
      },
      openFiles: [APP_DIFF]
    })

    expect(snapshot?.tabs).toMatchObject([
      {
        type: 'file',
        id: 'diff-tab-right',
        mode: 'diff',
        diffSource: 'unstaged',
        relativePath: 'src/app.ts'
      }
    ])
    expect(snapshot?.tabGroups).toEqual([
      group('group-right', 'diff-tab-right', ['diff-tab-right'], [])
    ])
    expect(snapshot?.tabGroupLayout).toEqual({ type: 'leaf', groupId: 'group-right' })
  })

  it('gates fallback editor active state on the worktree active tab type', () => {
    const state = {
      activeFileId: '/repo/other-worktree.ts',
      activeFileIdByWorktree: { 'wt-1': APP.id },
      groupsByWorktree: { 'wt-1': [group('group-1', APP.id, [])] },
      openFiles: [APP]
    }

    const terminalSnapshot = firstSnapshot({
      ...state,
      activeTabTypeByWorktree: { 'wt-1': 'terminal' }
    })
    const editorSnapshot = firstSnapshot({
      ...state,
      activeTabTypeByWorktree: { 'wt-1': 'editor' }
    })

    expect(terminalSnapshot?.tabs).toMatchObject([
      { type: 'file', id: APP.id, relativePath: 'src/app.ts', isActive: false }
    ])
    expect(terminalSnapshot?.activeTabId).toBeNull()
    expect(terminalSnapshot?.activeTabType).toBeNull()
    expect(editorSnapshot?.tabs).toMatchObject([
      { type: 'file', id: APP.id, relativePath: 'src/app.ts', isActive: true }
    ])
    expect(editorSnapshot?.activeTabId).toBe(APP.id)
    expect(editorSnapshot?.activeTabType).toBe('file')
  })

  it('keeps duplicate file ids scoped to their worktree', () => {
    const sharedRemotePath = '/home/dev/project/README.md'
    const previewId = `markdown-preview::${sharedRemotePath}`
    const readme = (worktreeId: string, relativePath: string, extra: object = {}) => ({
      ...openFile(relativePath, { language: 'markdown', worktreeId }),
      id: sharedRemotePath,
      filePath: sharedRemotePath,
      ...extra
    })
    const state = makeGraphState({
      tabBarOrderByWorktree: {
        'wt-1': [sharedRemotePath, previewId],
        'wt-2': [sharedRemotePath]
      },
      openFiles: [
        readme('wt-1', 'docs/wt-one.md', { isDirty: true }),
        readme('wt-2', 'docs/wt-two.md'),
        readme('wt-1', 'docs/wt-one.md', {
          id: previewId,
          mode: 'markdown-preview',
          markdownPreviewSourceFileId: sharedRemotePath
        })
      ]
    })

    const snapshotsByWorktree = new Map(
      buildMobileSessionTabSnapshots(state).map((snapshot) => [snapshot.worktree, snapshot])
    )

    expect(snapshotsByWorktree.get('wt-1')?.tabs).toMatchObject([
      { type: 'markdown', title: 'wt-one.md', sourceRelativePath: 'docs/wt-one.md' },
      { type: 'markdown', title: 'wt-one.md', sourceRelativePath: 'docs/wt-one.md' }
    ])
    expect(snapshotsByWorktree.get('wt-2')?.tabs).toMatchObject([
      { type: 'markdown', title: 'wt-two.md', sourceRelativePath: 'docs/wt-two.md' }
    ])
  })
})

function makeTab(overrides: Pick<Tab, 'id' | 'entityId' | 'contentType'>): Tab {
  return {
    groupId: 'group-1',
    worktreeId: 'wt-1',
    label: overrides.id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...overrides
  }
}

describe('mobile group order for chat tabs', () => {
  it('lists a chat where the tab bar shows it, under the id main publishes its row by', () => {
    const chat = makeTab({
      id: 'structured-agent-session-claude_a',
      entityId: 'claude_a',
      contentType: 'agent-session'
    })
    const editor = makeTab({ id: 'editor-tab-1', entityId: '/repo/a.ts', contentType: 'editor' })
    const state = makeGraphState({
      activeGroupIdByWorktree: { 'wt-1': 'group-1' },
      groupsByWorktree: {
        'wt-1': [
          {
            id: 'group-1',
            worktreeId: 'wt-1',
            activeTabId: chat.id,
            tabOrder: [chat.id, editor.id],
            recentTabIds: [editor.id, chat.id]
          }
        ]
      },
      unifiedTabsByWorktree: { 'wt-1': [chat, editor] },
      openFiles: [openFile('a.ts')]
    })

    const snapshot = buildMobileSessionTabSnapshots(state)[0]

    expect(snapshot?.tabGroups).toEqual([
      {
        id: 'group-1',
        activeTabId: 'agent-session:claude_a',
        tabOrder: ['agent-session:claude_a', 'editor-tab-1'],
        recentTabIds: ['editor-tab-1', 'agent-session:claude_a']
      }
    ])
  })
})

function listedMarkdownTab(isUntitled: boolean | undefined) {
  const state = makeGraphState({
    tabBarOrderByWorktree: { 'wt-1': ['/repo/untitled.md'] },
    openFiles: [
      openFile('untitled.md', {
        language: 'markdown',
        isDirty: true,
        ...(isUntitled === undefined ? {} : { isUntitled })
      })
    ]
  })
  return buildMobileSessionTabSnapshots(state)[0]?.tabs.find((tab) => tab.type === 'markdown')
}

describe('a listed Markdown tab', () => {
  it('says when its document is untitled, so a phone save cannot make the file', () => {
    expect(listedMarkdownTab(true)).toMatchObject({ isUntitled: true })
  })

  it('omits the flag for a named document', () => {
    expect(listedMarkdownTab(undefined)).not.toHaveProperty('isUntitled')
    expect(listedMarkdownTab(false)).not.toHaveProperty('isUntitled')
  })
})

describe.each(['check-details', 'conflict-review'] as const)('%s mobile publication', (mode) => {
  it.each(['tabless', 'legacy', 'grouped', 'fallback'] as const)(
    'withholds virtual files from %s tab lists and group references',
    (route) => {
      const worktreeId = 'repo::/repo'
      const virtualId = `${worktreeId}::${mode}::check-run:42`
      const virtualFile = {
        id: virtualId,
        filePath: virtualId,
        relativePath: 'e2e / changed e2e specs (1/1)',
        worktreeId,
        language: 'plaintext',
        mode,
        isDirty: false
      }
      const file = { ...openFile('app.ts'), worktreeId }
      const tabs: AppState['unifiedTabsByWorktree'][string] = [virtualFile, file].map(
        (entry, index) => ({
          id: `tab-${index}`,
          entityId: entry.id,
          groupId: 'group-1',
          worktreeId,
          contentType: index === 0 && route !== 'fallback' ? mode : 'editor',
          label: entry.relativePath,
          customLabel: null,
          color: null,
          sortOrder: index,
          createdAt: 0
        })
      )
      const state = makeGraphState({
        openFiles: [virtualFile, file],
        tabBarOrderByWorktree: { [worktreeId]: [virtualId, file.id] },
        activeFileIdByWorktree: { [worktreeId]: virtualId },
        activeTabTypeByWorktree: { [worktreeId]: 'editor' },
        activeGroupIdByWorktree: { [worktreeId]: 'group-1' },
        unifiedTabsByWorktree: route === 'tabless' ? {} : { [worktreeId]: tabs },
        groupsByWorktree:
          route === 'tabless' || route === 'legacy'
            ? {}
            : {
                [worktreeId]: [
                  {
                    id: 'group-1',
                    worktreeId,
                    activeTabId: 'tab-0',
                    tabOrder: route === 'fallback' ? [] : ['tab-0', 'tab-1'],
                    recentTabIds: ['tab-1', 'tab-0']
                  }
                ]
              }
      })

      const snapshot = buildMobileSessionTabSnapshots(state, false)[0]
      const fileTabId = route === 'tabless' ? file.id : 'tab-1'

      expect(snapshot?.tabs).toMatchObject([
        { id: fileTabId, type: 'file', relativePath: 'app.ts', isActive: false }
      ])
      expect(snapshot?.tabs).toHaveLength(1)
      expect(snapshot?.activeTabId).toBeNull()
      expect(snapshot?.activeTabType).toBeNull()
      if (route === 'tabless' || route === 'legacy') {
        expect(snapshot?.tabGroups).toBeUndefined()
      } else {
        expect(snapshot?.tabGroups).toEqual([
          {
            id: 'group-1',
            activeTabId: null,
            tabOrder: [fileTabId],
            recentTabIds: [fileTabId]
          }
        ])
      }
    }
  )
})
