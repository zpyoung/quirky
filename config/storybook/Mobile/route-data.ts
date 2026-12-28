import { MOBILE_TASKS_CAPABILITY } from '../../../mobile/src/tasks/mobile-tasks-capability'
import { folderWorkspaceRepoId } from '../../../src/shared/folder-workspace-worktree'
import type { GitDiffTextResult } from '../../../src/shared/git-diff-compare-types'
import type { GitScmRead, GitScmReply } from '../../../src/shared/git-graph-types'
import type { GitStatusEntry } from '../../../src/shared/git-status-types'
import type { GitHubWorkItem } from '../../../src/shared/github/work-item-types'
import type { RuntimeMobileSessionTabsResult } from '../../../src/shared/runtime-session-contracts'
import { createMobileTaskActions } from './task-actions'

export const mobileRoutePatterns = {
  home: '/h/[hostId]',
  'agent-history': '/h/[hostId]/agent-history/[worktreeId]',
  tasks: '/h/[hostId]/tasks',
  accounts: '/h/[hostId]/accounts',
  files: '/h/[hostId]/files/[worktreeId]',
  preview: '/h/[hostId]/files/preview/[worktreeId]',
  'source-control': '/h/[hostId]/source-control/[worktreeId]',
  review: '/h/[hostId]/review/[worktreeId]',
  session: '/h/[hostId]/session/[worktreeId]'
}

export type MobileFixtureOptions = {
  route: keyof typeof mobileRoutePatterns
  state?:
    | 'typical'
    | 'empty'
    | 'overloaded'
    | 'error'
    | 'retry'
    | 'loading'
    | 'offline'
    | 'reconnecting'
  pane?: 'terminal' | 'chat' | 'browser'
  preview?: 'markdown' | 'text' | 'image' | 'html' | 'pdf' | 'video' | 'audio'
}

export const mobileHost = {
  id: 'storybook-host',
  name: 'Mobile Studio',
  endpoint: 'ws://storybook.invalid',
  lastConnected: 1
}

const previewNames = {
  markdown: 'README.md',
  text: 'release.txt',
  image: 'release.png',
  html: 'release.html',
  pdf: 'release.pdf',
  audio: 'release.wav',
  video: 'release.webm'
}
const markdown =
  '# Mobile release notes\n\nThe workspace is ready for review.\n\n- Verify keyboard navigation\n- Check the file preview\n'
const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0n8AAAAASUVORK5CYII='
const timestamp = '2026-12-15T09:30:00.000Z'
const diffPath = 'src/layout.ts'
const diff: GitDiffTextResult = {
  kind: 'text',
  originalContent: 'export const padding = 12\n',
  modifiedContent: 'export const padding = 16\n',
  originalIsBinary: false,
  modifiedIsBinary: false
}

declare const QUIRKY_REVIEW_HTML_MARKER: boolean

export function createMobileRouteFixture(query: URLSearchParams) {
  const routeKey = query.get('route')
  const routeEntry = Object.entries(mobileRoutePatterns).find(([key]) => key === routeKey)
  if (!routeEntry) {
    throw new Error(`Unknown Storybook mobile route: ${routeKey}`)
  }
  const [, pattern] = routeEntry
  const state = query.get('state')
  const pane = query.get('pane')
  const folders = query.get('workspace') === 'folder'
  const content = query.get('content')
  const empty = state === 'empty'
  const count = empty ? 0 : state === 'overloaded' ? 24 : 1
  const worktreeName =
    content === 'unicode'
      ? 'Mobile workspace · 日本語'
      : content === 'longNames'
        ? 'Mobile workspace for accessibility and responsive layout verification'
        : 'Mobile workspace'
  const repoId = 'studio-repo'
  const root =
    content === 'longPaths'
      ? '/storybook/projects/design-systems/responsive-layout/mobile-application/workspaces/studio'
      : '/storybook/studio'
  const folderId = 'studio-folder'
  const folderGroupId = 'studio-group'
  const folderGroupName = 'Studio designs'
  const workspaceId = folders ? `folder:${folderId}` : `${repoId}::${root}`
  const name =
    Object.entries(previewNames).find(([kind]) => kind === query.get('preview'))?.[1] ??
    previewNames.markdown
  const worktree = {
    id: workspaceId,
    worktreeId: workspaceId,
    repoId,
    path: root,
    repo: 'Studio',
    name: worktreeName,
    displayName: worktreeName,
    status: 'active',
    workspaceKind: 'git',
    liveTerminalCount: 1,
    hasAttachedPty: true,
    unread: false,
    branch: 'feature/mobile-layout',
    baseRef: 'origin/main',
    createdAt: 1797327000000,
    lastActivityAt: 1797327000000
  }
  const pathname = pattern
    .replace('[hostId]', mobileHost.id)
    .replace('[worktreeId]', encodeURIComponent(workspaceId))
  const params: Record<string, string> = {}
  if (pattern.includes('[worktreeId]')) {
    params.name = worktreeName
    params.worktreeName = worktreeName
  }
  if (routeKey === 'preview') {
    params.name = name
    params.relativePath = name
  }
  const route = { pathname, params }
  // The screenshot E2E decodes this patch of color to prove the scriptless document painted.
  const htmlMarker = QUIRKY_REVIEW_HTML_MARKER
    ? '<div aria-hidden="true" style="width:64px;height:32px;background:#f0f"></div>'
    : ''
  const text = name.endsWith('.html')
    ? `<!doctype html><html lang="en"><title>Mobile release</title><main>${htmlMarker}<h1>Mobile release notes</h1><p>The workspace is ready for review.</p></main></html>`
    : name.endsWith('.txt')
      ? 'Mobile release notes\nThe workspace is ready for review.\n'
      : markdown
  const repo = {
    id: repoId,
    displayName: 'Studio',
    path: root,
    kind: 'git',
    defaultBranch: 'main',
    remoteUrl: 'https://github.com/storybook-fixtures/studio.git',
    gitHubOwner: 'storybook-fixtures',
    gitHubRepo: 'studio'
  }
  const directories = Array.from({ length: count }, (_, i) => ({
    name: i === 0 ? 'README.md' : `notes-${i}.md`,
    isDirectory: false
  }))
  if (!empty) {
    directories.push({ name: 'src', isDirectory: true })
  }
  const sessions = Array.from({ length: count }, (_, i) => ({
    id: `history-${i}`,
    executionHostId: 'local',
    agent: 'claude',
    sessionId: `session-${i}`,
    title: i === 0 ? 'Fix the explorer' : `Check mobile layout ${i + 1}`,
    cwd: root,
    branch: worktree.branch,
    model: 'opus',
    filePath: `${root}/.claude/session-${i}.jsonl`,
    codexHome: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    modifiedAt: timestamp,
    messageCount: 2,
    totalTokens: 1200,
    previewMessages: [
      { role: 'user', text: 'Check the file explorer on small screens.', timestamp }
    ]
  }))
  const issues = Array.from({ length: count }, (_, i): Omit<GitHubWorkItem, 'repoId'> => ({
    id: `issue-${i}`,
    type: 'issue',
    number: 41 + i,
    title: i === 0 ? 'Review mobile layout' : `Verify accessibility scenario ${i + 1}`,
    state: 'open',
    url: `https://github.com/storybook-fixtures/studio/issues/${41 + i}`,
    updatedAt: timestamp,
    labels: ['design'],
    author: 'studio'
  }))
  const accounts = {
    claude: {
      accounts: empty
        ? []
        : [{ id: 'studio-claude', email: 'design@example.com', authMethod: 'subscription-oauth' }],
      activeAccountId: empty ? null : 'studio-claude'
    },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: { claude: null, codex: null, inactiveClaudeAccounts: [], inactiveCodexAccounts: [] }
  }
  const gitEntries: GitStatusEntry[] = empty
    ? []
    : [{ path: diffPath, status: 'modified', area: 'unstaged', added: 1, removed: 1 }]
  const folderScm: Partial<Record<GitScmRead['kind'], GitScmReply>> = {}
  if (folders && routeKey === 'source-control') {
    folderScm.repositories = { kind: 'repositories', paths: [root] }
    folderScm.status = {
      kind: 'status',
      status: { branch: worktree.branch, entries: gitEntries, conflictOperation: 'unknown' }
    }
    folderScm['file-diff'] = { kind: 'file-diff', diff }
    folderScm.branches = {
      kind: 'branches',
      current: worktree.branch,
      local: ['main', worktree.branch],
      remote: ['origin/main']
    }
    folderScm['paused-operation'] = { kind: 'paused-operation', operation: null }
  }
  const tab: RuntimeMobileSessionTabsResult['tabs'][number] =
    pane === 'browser'
      ? {
          type: 'browser',
          id: 'mobile-browser',
          title: 'Release dashboard',
          browserWorkspaceId: 'studio-browser',
          browserPageId: 'studio-page',
          url: 'https://studio.example.invalid/release',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: true
        }
      : pane === 'chat'
        ? {
            type: 'agent-session',
            id: 'mobile-chat',
            title: 'Layout review',
            sessionId: 'studio-chat',
            agent: 'claude',
            chatProvider: true,
            isActive: true
          }
        : {
            type: 'terminal',
            id: 'mobile-terminal',
            title: 'Mobile build',
            parentTabId: 'mobile-terminal',
            leafId: 'mobile-leaf',
            terminal: 'studio-terminal',
            ptyId: 'studio-terminal',
            status: 'ready',
            isActive: true
          }
  const tabs: RuntimeMobileSessionTabsResult = {
    worktree: `id:${workspaceId}`,
    publicationEpoch: 'studio-tabs',
    snapshotVersion: 1,
    tabs: empty ? [] : [tab],
    activeGroupId: empty ? null : 'studio-tabs-group',
    activeTabId: empty ? null : tab.id,
    activeTabType: empty ? null : tab.type,
    tabGroups: empty ? [] : [{ id: 'studio-tabs-group', activeTabId: tab.id, tabOrder: [tab.id] }]
  }
  const replies: Record<string, unknown> = {
    'status.get': {
      protocolVersion: 9,
      minCompatibleMobileVersion: 1,
      appVersion: '1.4.200',
      capabilities: ['aiVault.v1', MOBILE_TASKS_CAPABILITY],
      floatingWorkspaceEnabled: false
    },
    'repo.list': { repos: [repo] },
    'worktree.ps': {
      worktrees: empty
        ? []
        : folders
          ? [
              {
                ...worktree,
                repoId: folderWorkspaceRepoId(folderGroupId),
                repo: folderGroupName,
                branch: '',
                baseRef: null,
                workspaceKind: 'folder-workspace'
              }
            ]
          : Array.from({ length: count }, (_, i) =>
              i === 0
                ? worktree
                : {
                    ...worktree,
                    id: `${workspaceId}-${i}`,
                    worktreeId: `${workspaceId}-${i}`,
                    path: `${root}-${i}`,
                    displayName: `Mobile workspace ${i + 1}`
                  }
            )
    },
    'worktree.show': { worktree },
    'folderWorkspace.list': {
      folderWorkspaces:
        folders && !empty
          ? [
              {
                id: folderId,
                projectGroupId: folderGroupId,
                name: worktreeName,
                folderPath: root,
                linkedTask: null,
                comment: '',
                isArchived: false,
                isUnread: false,
                isPinned: false,
                sortOrder: 0,
                createdAt: worktree.createdAt,
                updatedAt: worktree.createdAt,
                lastActivityAt: worktree.lastActivityAt
              }
            ]
          : []
    },
    'projectGroup.list': {
      groups: folders
        ? [
            {
              id: folderGroupId,
              name: folderGroupName,
              parentPath: root.slice(0, root.lastIndexOf('/')),
              parentGroupId: null,
              createdFrom: 'manual',
              tabOrder: 0,
              isCollapsed: false,
              color: null,
              createdAt: worktree.createdAt,
              updatedAt: worktree.createdAt
            }
          ]
        : []
    },
    'host.platform': { platform: 'darwin' },
    'ssh.listTargetSummaries': { targets: [] },
    'ui.get': { ui: { groupBy: 'none', sortBy: 'name', selectedRepoId: repoId } },
    'ui.set': {},
    'settings.get': { settings: { defaultTaskSource: 'github', defaultTaskViewPreset: 'issues' } },
    'settings.update': { settings: {} },
    'settings.getTerminalQuickCommands': { terminalQuickCommands: [] },
    'preflight.check': {
      git: { installed: true },
      gh: { installed: true, authenticated: true },
      glab: { installed: false, authenticated: false }
    },
    'linear.status': { connected: false },
    'jira.status': { connected: false },
    'github.repoSlug': { owner: 'storybook-fixtures', repo: 'studio' },
    'hostedReview.forBranch': null,
    'github.prForBranch': null,
    'github.listLabels': ['design'],
    'github.listAssignableUsers': [],
    'accounts.list': accounts,
    'files.readDir': { entries: directories, total: directories.length, hasMore: false },
    'files.list': {
      files: empty
        ? []
        : [
            ...directories
              .filter((item) => !item.isDirectory)
              .map((item) => ({ relativePath: item.name })),
            { relativePath: diffPath }
          ],
      truncated: false
    },
    'files.read': {
      content: empty ? '' : text,
      byteLength: empty ? 0 : text.length,
      truncated: false
    },
    'files.readPreview': {
      isBinary: true,
      content: image,
      mimeType: 'image/png',
      encoding: 'base64'
    },
    'aiVault.listSessions': { sessions, issues: [] },
    'git.status': { branch: worktree.branch, entries: gitEntries },
    'git.branchCompare': {
      summary: {
        baseRef: 'origin/main',
        compareRef: worktree.branch,
        changedFiles: 0,
        status: 'ready'
      },
      entries: []
    },
    'git.history': { items: [], hasMore: false },
    'git.diff': diff,
    'native.clipboard.write': { written: true },
    'agentSession.options': { models: [], current: {} },
    'session.tabs.list': tabs,
    'terminal.list': {
      terminals:
        pane === 'terminal' && !empty
          ? [
              {
                handle: 'studio-terminal',
                worktreeId: workspaceId,
                title: 'Mobile build',
                isActive: true
              }
            ]
          : [],
      totalCount: pane === 'terminal' && !empty ? 1 : 0,
      truncated: false
    },
    'terminal.send': { send: { handle: 'studio-terminal', accepted: true } }
  }
  const epoch = 'studio-epoch'
  const cursor = { epoch, sequence: 2 }
  const terminalScrollback = {
    type: 'scrollback',
    streamId: 1,
    truncated: false,
    serialized: 'studio $ pnpm check\r\n✓ Mobile layout checks passed\r\nstudio $ '
  }
  const streams: Record<string, unknown> = {
    'runtime.clientEvents.subscribe': {
      type: 'ready',
      subscriptionId: 'studio-client-events',
      snapshot: { sshStates: [] }
    },
    ...(state === 'loading' || state === 'error'
      ? {}
      : { 'session.tabs.subscribe': { type: 'snapshot', ...tabs } }),
    'terminal.subscribe': terminalScrollback,
    'agentSession.subscribe': {
      type: 'snapshot',
      sessionId: 'studio-chat',
      fence: 1,
      page: {
        sessionId: 'studio-chat',
        epoch,
        fence: 1,
        direction: 'tail',
        items: [
          {
            itemId: 'studio-prompt',
            revision: 1,
            sequence: 1,
            observedAt: 1,
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'Can you check the mobile layout?' }]
            }
          },
          {
            itemId: 'studio-answer',
            revision: 1,
            sequence: 2,
            observedAt: 2,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'The layout passes at both phone and tablet widths.' }]
            }
          }
        ],
        removedItemIds: [],
        submissions: [],
        window: {
          oldest: { epoch, sequence: 1 },
          newest: cursor,
          nextCursor: { epoch, sequence: 3 }
        },
        liveCursor: cursor,
        hasOlder: false,
        hasNewer: false
      }
    },
    ...(state === 'error' || state === 'loading' || state === 'retry'
      ? {}
      : { 'accounts.subscribe': { type: 'ready', snapshot: accounts } })
  }
  const requestsByRoute: Record<string, string[]> = {
    '/h/[hostId]': ['worktree.ps'],
    '/h/[hostId]/agent-history/[worktreeId]': ['aiVault.listSessions'],
    '/h/[hostId]/tasks': ['github.listWorkItems'],
    '/h/[hostId]/accounts': ['accounts.list'],
    '/h/[hostId]/files/[worktreeId]': ['files.readDir', 'files.list'],
    '/h/[hostId]/files/preview/[worktreeId]': ['files.read', 'files.readPreview', 'files.stat'],
    '/h/[hostId]/source-control/[worktreeId]': ['git.status'],
    '/h/[hostId]/review/[worktreeId]': ['git.status'],
    '/h/[hostId]/session/[worktreeId]': ['session.tabs.list']
  }
  return {
    pattern,
    route,
    state,
    pane,
    theme: query.get('theme') === 'light' ? 'light' : 'dark',
    wide: query.get('wide') === 'true',
    affectedMethods: requestsByRoute[pattern] ?? [],
    taskAction: createMobileTaskActions(repoId, issues),
    folderScm,
    replies,
    streams,
    terminalScrollback
  }
}
