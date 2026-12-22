import type { NotificationWorkspaceOwner } from '../../../../shared/notification-source'
import type { IDisposable } from '@xterm/xterm'
import type { ParsedAgentStatusPayload } from '../../../../shared/agent-status-types'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { TerminalLayoutSnapshot } from '../../../../shared/terminal-tab-types'
import type {
  PaneExternalDropHandler,
  PaneExternalDropResolver,
  PaneManager
} from '@/lib/pane-manager/pane-manager'
import type { EffectiveMacOptionAsAlt } from '@/lib/keyboard-layout/detect-option-as-alt'
import type { PaneCwdMap } from './resolve-split-cwd'
import type { PtyConnectionDeps, PtyPaneStartup } from './pty-connection-types'
import type { TerminalLinkActionRequester } from './terminal-link-action-request'
import type { TerminalLinkRoutingPreferenceRequester } from './terminal-url-link-hit-testing'
import type { DetachTerminalPaneToNewTab } from './terminal-pane-tab-detach'

export type TerminalPaneStartup = Exclude<PtyPaneStartup, null>

export type TerminalPaneIssueCommandSplit = {
  command: string
  env?: Record<string, string>
}

export type UseTerminalPaneLifecycleDeps = Pick<
  PtyConnectionDeps,
  | 'paneTransportsRef'
  | 'paneMode2031Ref'
  | 'paneKittyKeyboardModesRef'
  | 'replayingPanesRef'
  | 'isActiveRef'
  | 'isVisibleRef'
  | 'onPtyExitRef'
  | 'onAgentExitedRef'
  | 'onPtyErrorRef'
  | 'onPtyErrorClearedRef'
  | 'onPaneProcessDied'
  | 'onPtyRecoveryStateRef'
  | 'clearTabPtyId'
  | 'consumeSuppressedPtyExit'
  | 'isPtyShutdownPending'
  | 'updateTabTitle'
  | 'setRuntimePaneTitle'
  | 'clearRuntimePaneTitle'
  | 'updateTabPtyId'
  | 'markTerminalBell'
  | 'onShowSessionRestoredBanner'
  | 'setCacheTimerStartedAt'
  | 'syncPanePtyLayoutBinding'
  | 'syncPanePtyLayoutBindingForLeaf'
  | 'clearExitedPanePtyLayoutBinding'
  | 'clearExitedPanePtyLayoutBindingForLeaf'
  | 'onStartupBound'
  | 'refreshMobileOverlays'
> & {
  tabId: string
  worktreeId: string
  cwd?: string
  startup?: TerminalPaneStartup | null
  consumeTabIssueCommandSplit: (tabId: string) => TerminalPaneIssueCommandSplit | null
  isActive: boolean
  isVisible: boolean
  systemPrefersDark: boolean
  settings: GlobalSettings | null | undefined
  settingsRef: React.RefObject<GlobalSettings | null | undefined>
  requestOpenLinksInAppPreference: TerminalLinkRoutingPreferenceRequester
  requestTerminalLinkAction: TerminalLinkActionRequester
  /** Resolved Option-as-Alt: `'auto'` already mapped via the layout probe. */
  effectiveMacOptionAsAlt: EffectiveMacOptionAsAlt
  effectiveMacOptionAsAltRef: React.RefObject<EffectiveMacOptionAsAlt>
  initialLayoutRef: React.RefObject<TerminalLayoutSnapshot>
  failedScrollbackRefs: React.RefObject<ReadonlySet<string> | undefined>
  forgetPaneScrollback: (leafId: string) => void
  managerRef: React.RefObject<PaneManager | null>
  getTabWideAgentHintLeafId: () => string | null
  containerRef: React.RefObject<HTMLDivElement | null>
  expandedStyleSnapshotRef: React.MutableRefObject<
    Map<HTMLElement, { display: string; flex: string }>
  >
  /** Per-pane live cwd (from the OSC 7 handler). */
  paneCwdRef: React.RefObject<PaneCwdMap>
  paneLastThemeModeRef: React.RefObject<Map<number, 'dark' | 'light'>>
  panePtyBindingsRef: React.RefObject<Map<number, IDisposable>>
  dispatchNotification: (event: {
    source: 'terminal-bell' | 'agent-task-complete'
    ptyId?: string | null
    workspaceOwner?: NotificationWorkspaceOwner
    terminalTitle?: string
    paneKey?: string
    agentStatusSnapshot?: ParsedAgentStatusPayload
  }) => void
  setTabPaneExpanded: (tabId: string, expanded: boolean) => void
  setTabCanExpandPane: (tabId: string, canExpand: boolean) => void
  setExpandedPane: (paneId: number | null) => void
  syncExpandedLayout: () => void
  persistLayoutSnapshot: () => void
  showPaneTitle: (paneId: number, title: string | null) => void
  setPaneTitles: React.Dispatch<React.SetStateAction<Record<number, string>>>
  paneTitlesRef: React.RefObject<Record<number, string>>
  setRenamingPaneId: React.Dispatch<React.SetStateAction<number | null>>
  // Why: managerRef.getPanes() isn't reactive, so this dispatcher ticks effects when panes split/close.
  setPaneCount: React.Dispatch<React.SetStateAction<number>>
  // Why: same pane count != same geometry (drag-reorder moves without resizing).
  setPaneLayoutRevision: React.Dispatch<React.SetStateAction<number>>
  resolveExternalPaneDropTarget?: PaneExternalDropResolver
  onExternalPaneDrop?: PaneExternalDropHandler
  detachPaneToNewTab?: DetachTerminalPaneToNewTab
}
