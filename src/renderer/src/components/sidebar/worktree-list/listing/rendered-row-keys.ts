import { folderWorkspaceKey } from '../../../../../../shared/workspace-scope'
import { isViewSectionKey } from '../../../../../../shared/sidebar-list/group-keys'
import { getFolderRowSidebarKey } from '../navigation/render-row-lookup'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/host-section-rows'

/** Every key the rendered rows answer to, for reveal and scroll lookups. */
export function collectRenderedSidebarRowKeys(sectionRows: readonly HostSectionRow[]): Set<string> {
  const keys = new Set<string>()
  for (const row of sectionRows) {
    if (row.type === 'header') {
      keys.add(row.key)
    } else if (row.type === 'item') {
      keys.add(row.rowKey)
    } else if (row.type === 'folder-workspace') {
      keys.add(getFolderRowSidebarKey(row))
      if (!isViewSectionKey(row.sectionKey)) {
        keys.add(folderWorkspaceKey(row.folderWorkspace.id))
      }
    } else if (row.type === 'pending-creation') {
      keys.add(`pending:${row.creationId}`)
    } else if (row.type === 'imported-worktrees-card') {
      keys.add(row.key)
    } else if (row.type === 'new-external-worktrees-inbox') {
      keys.add(row.key)
    }
  }
  return keys
}
