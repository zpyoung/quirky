import { LayoutDashboard } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useResourceViewList } from './use-resource-views'

/** Stays out of the menu until the project has a view to review or open. */
export function SavedViewsMenuItem({
  worktreeId,
  target
}: {
  worktreeId: string
  target: RuntimeClientTarget
}): React.JSX.Element | null {
  const { answer } = useResourceViewList(target, worktreeId)
  const openModal = useAppStore((state) => state.openModal)
  if (!answer || 'status' in answer || answer.views.length === 0) {
    return null
  }
  return (
    <DropdownMenuItem onSelect={() => openModal('saved-views', { worktreeId })}>
      <LayoutDashboard className="size-4 text-muted-foreground" />
      <span className="truncate">
        {translate('components.pluginTab.resourceView.title', 'Saved views')}
      </span>
    </DropdownMenuItem>
  )
}
