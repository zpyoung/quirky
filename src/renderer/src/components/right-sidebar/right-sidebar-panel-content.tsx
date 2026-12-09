import { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/lib/lazy-with-retry'
import type { ActiveRightSidebarTab } from '@/store/slices/editor'
import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-manifest'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'

const FileExplorer = lazy(() => import('./FileExplorer'))
const SourceControl = lazy(() => import('./SourceControl'))
const FolderSourceControl = lazy(() => import('./folder-source-control-panel'))
const ChecksPanel = lazy(() => import('./ChecksPanel'))
const PortsPanel = lazy(() => import('./PortsPanel'))
const AiVaultSidebarPanel = lazy(() => import('./AiVaultSidebarPanel'))
const SessionInfoPanel = lazy(() => import('./fork-session-info/SessionInfoPanel'))
const WorkstreamPanel = lazy(() => import('../fork-workstreams/WorkstreamPanel'))
const FolderWorkspaceWorktreesPanel = lazy(() => import('./FolderWorkspaceWorktreesPanel'))
const FolderWorkspacePrChecksPanel = lazy(() => import('./FolderWorkspacePrChecksPanel'))
const IssuesPanel = lazy(() => import('./IssuesPanel'))
const PluginPanel = lazy(() => import('./PluginPanel'))
const AvatarPane = lazy(() => import('../avatar/AvatarPane'))
const BotHomePanel = lazy(() => import('../bots/BotHomePanel'))
const NeedsYouPanel = lazy(() => import('../needs-you/NeedsYouPanel'))

type RightSidebarPanelContentProps = {
  effectiveTab: ActiveRightSidebarTab
  rightSidebarOpen: boolean
  activeFolderWorkspaceKey?: string | null
}

export function RightSidebarPanelContent({
  effectiveTab,
  rightSidebarOpen,
  activeFolderWorkspaceKey
}: RightSidebarPanelContentProps): React.JSX.Element {
  const scope = activeFolderWorkspaceKey ? parseWorkspaceKey(activeFolderWorkspaceKey) : null
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <Suspense fallback={null}>
        {effectiveTab === 'explorer' && <FileExplorer />}
        {effectiveTab === 'source-control' &&
          (scope?.type === 'folder' ? (
            <FolderSourceControl folderWorkspaceId={scope.folderWorkspaceId} />
          ) : (
            <SourceControl />
          ))}
        {effectiveTab === 'checks' && <ChecksPanel />}
        {/* Why: SSH port forwarding still depends on the raw ports.detect data,
            which the workspace-scoped status bar popover intentionally does not
            expose. Keep this panel reachable only for SSH worktrees. */}
        {effectiveTab === 'ports' && (
          <PortsPanel isVisible={rightSidebarOpen && effectiveTab === 'ports'} />
        )}
        {effectiveTab === 'vault' && <AiVaultSidebarPanel />}
        {effectiveTab === 'session-info' && <SessionInfoPanel />}
        {effectiveTab === 'needs-you' && <NeedsYouPanel />}
        {effectiveTab === 'workstream' && <WorkstreamPanel />}
        {effectiveTab === 'avatar' && <AvatarPane sidebarOpen={rightSidebarOpen} />}
        {effectiveTab === 'bots' && <BotHomePanel />}
        {effectiveTab === 'workspaces' && <FolderWorkspaceWorktreesPanel />}
        {effectiveTab === 'pr-checks' && (
          <FolderWorkspacePrChecksPanel
            isVisible={rightSidebarOpen && effectiveTab === 'pr-checks'}
          />
        )}
        {/* Why: a persisted 'ledger' tab predates Issues and shows the same panel. */}
        {(effectiveTab === 'issues' || effectiveTab === 'ledger') && (
          <IssuesPanel isVisible={rightSidebarOpen} />
        )}
        {/* Plugin-contributed tabs route by key prefix; the panel itself
            handles plugins that have since been uninstalled or disabled.
            Why key: switching plugin tabs must remount the sandboxed iframe —
            a reused frame could keep posting messages while the bridge is
            rebound under the next plugin's identity. */}
        {isPluginPanelTabKey(effectiveTab) && (
          <PluginPanel key={effectiveTab} tabKey={effectiveTab} />
        )}
      </Suspense>
    </div>
  )
}
