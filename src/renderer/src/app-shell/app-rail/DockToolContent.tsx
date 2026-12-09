import { lazyWithRetry } from '@/lib/lazy-with-retry'
import { useAppStore } from '@/store'
import Sidebar from '@/components/Sidebar'
import { RightSidebarPanelContent } from '@/components/right-sidebar/right-sidebar-panel-content'
import WorkstreamsSidebarSection from '@/components/fork-workstreams/WorkstreamsSidebarSection'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-tab-key'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome-types'
import type { VirtualizedScrollAnchor } from '@/hooks/useVirtualizedScrollAnchor'
import type { RefObject } from 'react'
import type { DockToolId } from './dock-layout'

const HeimdallPage = lazyWithRetry(() => import('@/fork-heimdall/HeimdallPage'))
const LoopsPanel = lazyWithRetry(() => import('@/fork-loops/LoopsPanel'))

const SIDEBAR_PANEL: Partial<Record<DockToolId, ActiveRightSidebarTab>> = {
  'needs-you': 'needs-you',
  issues: 'issues',
  workstreams: 'workstream',
  avatar: 'avatar',
  files: 'explorer',
  'source-control': 'source-control',
  'folder-source-control': 'source-control',
  'folder-checks': 'pr-checks',
  'attached-worktrees': 'workspaces',
  checks: 'checks',
  'agent-sessions': 'vault',
  'session-info': 'session-info',
  ports: 'ports',
  bots: 'bots'
}

type DockToolContentProps = {
  id: DockToolId
  visible: boolean
  scrollOffsetRef: RefObject<number>
  scrollAnchorRef: RefObject<VirtualizedScrollAnchor | null>
}

export function DockToolContent({
  id,
  visible,
  scrollOffsetRef,
  scrollAnchorRef
}: DockToolContentProps) {
  const worktreeId = useAppStore((state) => state.activeWorktreeId)
  const fromPairedHost = useAppStore((state) =>
    worktreeId ? Boolean(state.getKnownWorktreeById(worktreeId)?.runtimeOwnerEnvironmentId) : false
  )
  if (id === 'worktrees') {
    return (
      <Sidebar
        docked
        worktreeScrollOffsetRef={scrollOffsetRef}
        worktreeScrollAnchorRef={scrollAnchorRef}
      />
    )
  }
  if (id === 'heimdall') {
    return visible ? <HeimdallPage compact /> : null
  }
  if (id === 'loops') {
    return (
      <LoopsPanel
        hostReportsLoops={!fromPairedHost && typeof window.api?.loops?.list === 'function'}
      />
    )
  }
  const panel = isPluginPanelTabKey(id) ? id : SIDEBAR_PANEL[id]
  if (!panel) {
    return null
  }
  return (
    <>
      {id === 'workstreams' ? <WorkstreamsSidebarSection /> : null}
      <RightSidebarPanelContent
        effectiveTab={panel}
        rightSidebarOpen={visible}
        activeFolderWorkspaceKey={
          worktreeId && parseWorkspaceKey(worktreeId)?.type === 'folder' ? worktreeId : null
        }
        docked
      />
    </>
  )
}
