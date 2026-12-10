import { routeNativeChatHref } from '../../../../shared/native-chat-href-routing'
import {
  parseExplicitFileLinkTarget,
  resolveExplicitFileLinkTarget,
  resolveExplicitFileLinkTargetPath
} from '@/lib/explicit-file-link-target'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../shared/tab-types'
import { resolveOwnedNativeChatTabDirectory } from './native-chat-tab-directory'
import { resolveWorkspaceDirectory } from '@/lib/workspace-directory'
import { isFloatingWorkspaceId } from '../../../../shared/floating-workspace-worktree'
import { parseExecutionHostId } from '../../../../shared/execution-host'

export type NativeChatFileLinkContext = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId: string | null
  /** The chat's own tab (terminal or agent-session); editor opens place beside its group. */
  sourceTabId?: string
  pathBase?: string
}

export type NativeChatResolvedFileLink = {
  absolutePath: string
  line: number | null
  column: number | null
}

export type NativeChatFileLinkState = Pick<
  AppState,
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'floatingWorkspacePath'
  | 'projectGroups'
  | 'repos'
  | 'settings'
  | 'tabsByWorktree'
  | 'worktreesByRepo'
> & {
  unifiedTabsByWorktree?: AppState['unifiedTabsByWorktree']
  structuredSessionLaunchDirectoryByTabId?: AppState['structuredSessionLaunchDirectoryByTabId']
}

export function findTerminalTabWorktreeId(
  tabsByWorktree: NativeChatFileLinkState['tabsByWorktree'],
  terminalTabId: string
): string | null {
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    // Why: tabsByWorktree stores TerminalTab records; unified tabs carry
    // entityId, but the terminal owner lookup must use the backing tab id.
    if (tabs.some((tab) => tab.id === terminalTabId)) {
      return worktreeId
    }
  }
  return null
}

function findStructuredTabWorktreeId(
  unifiedTabsByWorktree: NativeChatFileLinkState['unifiedTabsByWorktree'],
  tabId: string
): string | null {
  for (const [worktreeId, tabs] of Object.entries(unifiedTabsByWorktree ?? {})) {
    if (tabs.some((tab) => tab.id === tabId && tab.contentType === 'agent-session')) {
      return worktreeId
    }
  }
  return null
}

/** The workspace that owns a native chat tab, independent of whether its directory is known. */
export function findNativeChatTabOwnerWorktreeId(
  state: Pick<NativeChatFileLinkState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>,
  tabId: string
): string | null {
  return (
    findTerminalTabWorktreeId(state.tabsByWorktree, tabId) ??
    findStructuredTabWorktreeId(state.unifiedTabsByWorktree, tabId)
  )
}

export function createNativeChatTabOwnerSelector(tabId: string) {
  let terminalTabs: NativeChatFileLinkState['tabsByWorktree'] | null = null
  let unifiedTabs: NativeChatFileLinkState['unifiedTabsByWorktree']
  let owner: string | null = null
  return (state: Pick<NativeChatFileLinkState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>) => {
    // Hidden chats still subscribe; ownership changes only with the immutable tab maps.
    if (terminalTabs !== state.tabsByWorktree || unifiedTabs !== state.unifiedTabsByWorktree) {
      owner = findNativeChatTabOwnerWorktreeId(state, tabId)
      terminalTabs = state.tabsByWorktree
      unifiedTabs = state.unifiedTabsByWorktree
    }
    return owner
  }
}

export function resolveNativeChatFileLinkContext(
  state: NativeChatFileLinkState,
  terminalTabId: string
): NativeChatFileLinkContext | null {
  const worktreeId = findNativeChatTabOwnerWorktreeId(state, terminalTabId)
  if (!worktreeId) {
    return null
  }
  const tab = state.unifiedTabsByWorktree?.[worktreeId]?.find((row) => row.id === terminalTabId)
  return resolveNativeChatFileLinkContextForOwner(state, terminalTabId, worktreeId, tab)
}

export function createNativeChatFileLinkContextSelector(tabId: string) {
  const selectOwner = createNativeChatTabOwnerSelector(tabId)
  let tabs: readonly Tab[] | undefined
  let tab: Tab | undefined
  return (state: NativeChatFileLinkState) => {
    const worktreeId = selectOwner(state)
    if (!worktreeId) {
      return null
    }
    const current = state.unifiedTabsByWorktree?.[worktreeId]
    if (current !== tabs) {
      tabs = current
      tab = current?.find((row) => row.id === tabId)
    }
    return resolveNativeChatFileLinkContextForOwner(state, tabId, worktreeId, tab)
  }
}

function resolveNativeChatFileLinkContextForOwner(
  state: NativeChatFileLinkState,
  terminalTabId: string,
  worktreeId: string,
  tab: Tab | undefined
): NativeChatFileLinkContext | null {
  const owner = tab?.executionHostId
  const resolved = resolveOwnedNativeChatTabDirectory(state, tab, worktreeId, owner)
  if (resolved.status !== 'resolved') {
    return null
  }
  const { directory } = resolved
  const worktreePath = isFloatingWorkspaceId(worktreeId)
    ? directory
    : resolveWorkspaceDirectory(state, worktreeId, owner)
  if (!worktreePath) {
    return null
  }

  const host = parseExecutionHostId(owner)
  return {
    worktreeId,
    worktreePath,
    runtimeEnvironmentId:
      host?.kind === 'runtime'
        ? host.environmentId
        : host?.kind === 'local'
          ? null
          : runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId),
    ...(directory !== worktreePath ? { pathBase: directory } : {}),
    sourceTabId: terminalTabId
  }
}

function resolvePathText(
  pathText: string,
  fallbackLine: number | null,
  fallbackColumn: number | null,
  context: NativeChatFileLinkContext
): NativeChatResolvedFileLink | null {
  const parsed = parseExplicitFileLinkTarget(pathText, { allowRelativeDirectoryPath: true })
  if (!parsed) {
    return null
  }
  // Native chat hrefs are explicit agent-authored links, so avoid the terminal
  // detector's conservative extension/filename filters.
  const resolved = resolveExplicitFileLinkTarget(parsed, context.pathBase ?? context.worktreePath)
  if (!resolved) {
    return null
  }
  return {
    absolutePath: resolved.absolutePath,
    line: resolved.line ?? fallbackLine,
    column: resolved.column ?? fallbackColumn
  }
}

export function resolveNativeChatFileLink(
  href: string | undefined,
  context: NativeChatFileLinkContext | null
): NativeChatResolvedFileLink | null {
  if (!context) {
    return null
  }
  const route = routeNativeChatHref(href)
  if (route.kind !== 'file') {
    return null
  }
  if (route.pathKind === 'literal') {
    const absolutePath = resolveExplicitFileLinkTargetPath(
      route.pathText,
      context.pathBase ?? context.worktreePath
    )
    return absolutePath ? { absolutePath, line: null, column: null } : null
  }
  return resolvePathText(route.pathText, route.line, route.column, context)
}
