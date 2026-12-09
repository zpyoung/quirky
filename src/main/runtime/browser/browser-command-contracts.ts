import type { AgentBrowserBridge } from '../../browser/agent-browser-bridge'
import type { ExecutionHostId } from '../../../shared/execution-host'
import type { BrowserNetworkExecutionHost } from '../../../shared/browser-network-execution-host'
import type { BrowserHostLeaseRegistry } from '../browser-host/browser-host-lease-registry'
import type { RuntimeBrowserPageRegistry } from '../runtime-browser-page-registry'
import type { BrowserHostRequestRegistry } from '../browser-host/browser-host-request-registry'
import type { BrowserWindow } from 'electron'
import type { BrowserBackend } from '../../browser/browser-backend'
import type { BrowserSessionTabSelectionOptions } from '../browser-tab-create-publication'
import type { ServeBrowserTabs } from '../serve-browser-tabs'
import type { BrowserTabBarEntry } from './browser-tab-listing'
import type { BrowserPageAnnotation } from '../../../shared/browser-grab-types'

export type BrowserCommandTargetParams = {
  worktree?: string
  page?: string
  expectUrl?: string
}

export type ResolvedBrowserCommandTarget = {
  worktreeId?: string
  browserPageId?: string
}

export type ResolvedBrowserPageWebContents = {
  browserPageId: string
  webContents: Electron.WebContents
}

export type RuntimeBrowserCommandHost = {
  getRuntimeId(): string
  getAgentBrowserBridge(): AgentBrowserBridge | null
  resolveWorktreeSelector(selector: string): Promise<{
    id: string
    repoId?: string
    hostId?: ExecutionHostId
  }>
  resolveBrowserWorkspace(selector: string): Promise<{
    id: string
    repoId?: string
    hostId?: ExecutionHostId
  }>
  resolveBrowserNetworkExecutionHost(worktree?: {
    id: string
    repoId?: string
    hostId?: ExecutionHostId
  }): BrowserNetworkExecutionHost | Promise<BrowserNetworkExecutionHost>
  getBrowserHostLeaseRegistry(): BrowserHostLeaseRegistry
  getBrowserHostRequestRegistry?(): BrowserHostRequestRegistry
  getRuntimeBrowserPageRegistry(): RuntimeBrowserPageRegistry
  getAuthoritativeWindow(): BrowserWindow
  getAvailableAuthoritativeWindow(): BrowserWindow | null
  // Why: headless serve backs pages with a main-process offscreen backend; null when the environment can't support offscreen browsing.
  getOffscreenBrowserBackend(): BrowserBackend | null
  // Why: the session-tab snapshot owns focus, so a headless create must mark itself active or paired clients snap back to a terminal.
  markHeadlessBrowserSessionTabActive?(
    worktreeId: string | undefined,
    browserPageId: string,
    options?: BrowserSessionTabSelectionOptions
  ): void
  notifyHeadlessBrowserSessionTabsChanged?(worktreeId: string): void
  /** The tab bar's browser tabs, loaded or not, from the published session snapshot. */
  readBrowserTabBar?(worktreeId: string | undefined): BrowserTabBarEntry[]
  /** A page's unsent notes; see readSavedBrowserPageAnnotations. */
  readBrowserPageAnnotations?(browserPageId: string): BrowserPageAnnotation[]
  /** True when a runtime-owned session row for that page existed and was retired. */
  retireRuntimeOwnedBrowserSessionTab?(worktreeId: string, browserPageId: string): boolean | void
  /** Saved tabs on a host with no window; opened and start do nothing with one, hasStartable reads them either way. */
  serveBrowserTabs?: Pick<ServeBrowserTabs, 'opened' | 'start' | 'hasStartable'> &
    Partial<Pick<ServeBrowserTabs, 'savedWorktreeOf'>>
}
