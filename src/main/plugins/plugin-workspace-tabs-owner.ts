import type { BrowserTabFound } from '../../shared/browser-tab-create-request'
import {
  isTerminalWorkspaceEmptiedOnPurpose,
  MAX_CLOSED_TERMINAL_TAB_TOMBSTONES
} from '../../shared/closed-terminal-tab-tombstones'
import type {
  WorkspaceTabState,
  WorkspaceTabsOpenResult,
  WorkspaceTabUnavailable
} from '../../shared/plugins/workspace-tabs'
import { leafIdsOf } from '../../shared/workspace-layout/workspace-layout-command-steps'
import {
  editorTabFile,
  sameEditorFile
} from '../../shared/workspace-layout/workspace-layout-editor-tab-file'
import type { LoadedWorkspaceLayout } from '../../shared/workspace-layout/workspace-layout-load-types'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { filesAsShown } from './editor-tab-symlinks'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'
import type { TerminalPane, WorkspaceFile, WorkspaceTabsPort } from './plugin-workspace-tabs'

/** The one runtime of this host. A terminal takes no command, directory, environment or agent. */
export type WorkspaceTabsRuntime = Pick<
  QuirkyRuntimeService,
  'workspaceTabRecords' | 'openEditorTabInBackground'
> & {
  createTerminal: (
    workspaceSelector: string,
    options: TerminalPane & {
      presentation: 'background'
      title: string
      namesBackgroundTab: true
    }
  ) => Promise<{ isReattach?: true }>
}

/** Asks the window for a page. Null when there is no window. */
export type FindOrOpenPage = (request: {
  worktreeId: string
  url: string
  browserPageId?: string
  create: boolean
}) => Promise<BrowserTabFound | null>

const unavailable = (reason: WorkspaceTabUnavailable['reason']): WorkspaceTabUnavailable => ({
  status: 'unavailable',
  reason
})

/** Every host can look. Only one with a window opens anything, and never brings it to the front. */
export function workspaceTabsOwner(
  runtime: WorkspaceTabsRuntime,
  resolveWorkspace: (workspaceId: string) => Promise<ResolvedSnapshotWorkspace>,
  desktop?: { page: FindOrOpenPage }
): WorkspaceTabsPort {
  /** One at a time in each workspace, so two opens can't both find a tab missing. */
  const turns = new Map<string, Promise<unknown>>()
  const running: string[] = []

  async function inTurn<T>(worktreeId: string, tabId: string, work: () => Promise<T>): Promise<T> {
    const before = turns.get(worktreeId)
    running.push(tabId)
    const turn = (async () => {
      await before?.catch(() => {})
      return work()
    })()
    turns.set(worktreeId, turn)
    try {
      return await turn
    } finally {
      running.splice(running.indexOf(tabId), 1)
      if (turns.get(worktreeId) === turn) {
        turns.delete(worktreeId)
      }
    }
  }

  const shownIn = (worktreeId: string, files: WorkspaceFile[]) =>
    filesAsShown(runtime.workspaceTabRecords(worktreeId)?.layout.workspaces[worktreeId], files)

  return {
    async find(workspaceId, items) {
      const worktreeId = layoutKey(workspaceId)
      const pages = new Map<(typeof items)[number], BrowserTabFound>()
      let hasWindow = desktop !== undefined
      for (const item of items) {
        if (item.kind === 'page') {
          const { url, tabId } = item
          const found = await desktop
            ?.page({ worktreeId, url, browserPageId: tabId, create: false })
            .catch(() => 'silent' as const)
          // A window that didn't answer once would only use up the time for the rest.
          if (!found || found === 'silent') {
            hasWindow &&= found === 'silent'
            break
          }
          pages.set(item, found)
        }
      }
      const files = await shownIn(
        worktreeId,
        items.flatMap((item) => (item.kind === 'file' && item.file ? [item.file] : []))
      )
      const records = runtime.workspaceTabRecords(worktreeId)
      return {
        neverOpened: records !== null && isNeverOpened(records, worktreeId),
        items: items.map((item): WorkspaceTabState => {
          const tabId = item.kind === 'terminal' ? item.pane?.tabId : item.tabId
          if (tabId !== undefined && running.includes(tabId)) {
            return { state: 'unknown' }
          }
          if (item.kind === 'page') {
            const page = pageState(pages.get(item))
            return page.state === 'unknown' && !hasWindow ? { ...page, reason: 'no_window' } : page
          }
          if (!records) {
            return { state: 'unknown' }
          }
          // The desktop app opens these through the tab layout, with or without a window.
          const missing = desktop ? {} : { reason: 'no_window' as const }
          if (item.kind === 'file') {
            const file = item.file && (files.get(item.file) ?? item.file)
            const tab = editorTab(records, worktreeId, file, item.tabId)
            return tab ? { state: 'open', ...tab } : { state: 'absent', ...missing }
          }
          const state = item.pane ? terminalState(records, item.pane) : 'absent'
          return state === 'open' ? { state } : { state, ...missing }
        })
      }
    },

    open(workspaceId, tabId, prepare) {
      const worktreeId = layoutKey(workspaceId)
      return inTurn(worktreeId, tabId, async (): Promise<WorkspaceTabsOpenResult> => {
        if (!desktop) {
          return unavailable('no_window')
        }
        const item = await prepare()
        if ('status' in item) {
          return item
        }
        const shown =
          item.kind === 'file' ? (await shownIn(worktreeId, [item.file])).get(item.file) : undefined
        const records = runtime.workspaceTabRecords(worktreeId)
        if (!records) {
          return unavailable('offline')
        }
        if (isNeverOpened(records, worktreeId)) {
          return unavailable('never_opened')
        }
        if (item.kind === 'page') {
          const { url } = item
          return desktop
            .page({ worktreeId, url, browserPageId: tabId, create: true })
            .then(openedPage, () => unavailable('no_answer'))
        }
        const tab = editorTab(records, worktreeId, shown ?? item.file, tabId)
        if (tab) {
          return { status: 'reused', ...tab }
        }
        const { absolutePath: filePath, path: relativePath } = item.file
        try {
          await runtime.openEditorTabInBackground(worktreeId, { filePath, relativePath }, tabId)
        } catch (error) {
          if (messageOf(error) === 'not_owned') {
            return unavailable('not_owned')
          }
          throw new Error('tab_open_failed')
        }
        return { status: 'opened' }
      })
    },

    startTerminal(workspaceId, pane, title, prepare) {
      const worktreeId = layoutKey(workspaceId)
      return inTurn(worktreeId, pane.tabId, async () => {
        if (!desktop) {
          return unavailable('no_window')
        }
        const workspace = await resolveWorkspace(workspaceId)
        if (!workspace || workspace.remote) {
          return unavailable(workspace ? 'remote' : 'offline')
        }
        await prepare()
        const records = runtime.workspaceTabRecords(worktreeId)
        if (!records) {
          return unavailable('offline')
        }
        if (terminalState(records, pane) === 'open') {
          return { status: 'exists' }
        }
        // A full list of closes doesn't stop a new terminal, or a busy host could never start one.
        if (closedTabIds(records).includes(pane.tabId)) {
          return { status: 'closed' }
        }
        if (isNeverOpened(records, worktreeId)) {
          return unavailable('never_opened')
        }
        try {
          const { isReattach } = await runtime.createTerminal(`id:${worktreeId}`, {
            ...pane,
            presentation: 'background',
            title,
            namesBackgroundTab: true
          })
          return { status: isReattach ? 'exists' : 'started' }
        } catch (error) {
          if (messageOf(error) === 'tab_closed') {
            return { status: 'closed' }
          }
          // The error can name a path on this host.
          throw new Error('terminal_start_failed')
        }
      })
    }
  }
}

/** The tab layout names a worktree by its bare ID and a folder by its prefixed one. */
const layoutKey = (workspaceId: string) => workspaceId.replace(/^worktree:/, '')

const messageOf = (error: unknown) => (error instanceof Error ? error.message : null)

function pageState(found: BrowserTabFound | undefined): WorkspaceTabState {
  switch (found) {
    case 'reused':
    case 'opened':
      return { state: 'open' }
    case 'elsewhere':
      return { state: 'open', elsewhere: true }
    case 'none':
      return { state: 'absent' }
    default:
      return { state: 'unknown' }
  }
}

function openedPage(found: BrowserTabFound | null): WorkspaceTabsOpenResult {
  switch (found) {
    case 'reused':
    case 'opened':
      return { status: found }
    case 'elsewhere':
      return { status: 'reused', elsewhere: true }
    case 'none':
      return unavailable('no_answer')
    case null:
      return unavailable('no_window')
  }
}

/** The first tab of a workspace makes Quirky skip its default tabs, so a plugin never opens it. */
function isNeverOpened({ layout }: LoadedWorkspaceLayout, worktreeId: string): boolean {
  const { tabs = [], closedTerminalTabs = {} } = layout.workspaces[worktreeId] ?? {}
  if (tabs.length > 0 || layout.records.defaultTabsAppliedByWorkspace?.[worktreeId]) {
    return false
  }
  // Only a project that configures default tabs gets the mark, so a close is evidence too.
  const closed = Object.entries(closedTerminalTabs).map(([tabId, record]) => [
    tabId,
    { ...record, worktreeId }
  ])
  return !isTerminalWorkspaceEmptiedOnPurpose(
    {
      tabsByWorktree: { [worktreeId]: tabs },
      closedTerminalTabTombstonesByTabId: Object.fromEntries(closed)
    },
    worktreeId
  )
}

/** A tab in any group that shows the file, else the operation's own tab. */
function editorTab(
  { layout }: LoadedWorkspaceLayout,
  worktreeId: string,
  file: WorkspaceFile | null,
  tabId: string | undefined
): { elsewhere?: true } | null {
  const workspace = layout.workspaces[worktreeId]
  if (!workspace) {
    return null
  }
  const shows = (entityId: string) => {
    const shown = editorTabFile(workspace, entityId)
    return !!file && !!shown && sameEditorFile(shown, { filePath: file.absolutePath })
  }
  if (workspace.tabs.some((tab) => tab.kind === 'editor' && shows(tab.entityId))) {
    return {}
  }
  return workspace.tabs.some((tab) => tab.id === tabId) ? (file ? { elsewhere: true } : {}) : null
}

const closedTabIds = ({ layout, carried }: LoadedWorkspaceLayout): string[] => [
  ...Object.values(layout.workspaces).flatMap(({ closedTerminalTabs }) =>
    Object.keys(closedTerminalTabs ?? {})
  ),
  ...Object.keys(carried.unplacedClosedTabs)
]

/** Looks for the pane before its tab, because a user can move it to another tab or workspace. */
function terminalState(
  records: LoadedWorkspaceLayout,
  { tabId, leafId }: TerminalPane
): WorkspaceTabState['state'] {
  const terminals = Object.values(records.layout.workspaces).flatMap(({ tabs }) =>
    tabs.flatMap((tab) => (tab.kind === 'terminal' ? [tab] : []))
  )
  if (
    terminals.some((tab) => leafIdsOf(tab).includes(leafId)) ||
    terminals.some((tab) => tab.id === tabId || tab.entityId === tabId)
  ) {
    return 'open'
  }
  const closed = closedTabIds(records)
  return closed.includes(tabId) || closed.length >= MAX_CLOSED_TERMINAL_TAB_TOMBSTONES
    ? 'closed'
    : 'absent'
}
