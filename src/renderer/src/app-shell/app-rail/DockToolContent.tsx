import { useEffect } from 'react'
import { navigatePluginPanel } from '@/lib/plugin-panel-navigation'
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
  target?: { generation: string; projectKey: string; slotId: string }
  scrollOffsetRef: RefObject<number>
  scrollAnchorRef: RefObject<VirtualizedScrollAnchor | null>
}

export function DockToolContent({
  id,
  visible,
  target,
  scrollOffsetRef,
  scrollAnchorRef
}: DockToolContentProps) {
  const worktreeId = useAppStore((state) => state.activeWorktreeId)
  const { generation, projectKey, slotId } = target ?? {}
  useEffect(() => {
    if (visible && generation && projectKey && slotId && isPluginPanelTabKey(id)) {
      navigatePluginPanel({ tabId: `dock:${id}`, generation }, { slotId, projectKey })
    }
  }, [id, visible, generation, projectKey, slotId])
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
    return <LoopsPanel visible={visible} />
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
