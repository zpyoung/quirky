import { ChevronDown, Folder, FolderOpen } from 'lucide-react'
import { cn } from '@/lib/utils'

/** Chevron, folder icon and name of a collapsible directory row in a changed-file tree. */
export function TreeDirectoryLabel({
  name,
  isCollapsed
}: {
  name: string
  isCollapsed: boolean
}): React.JSX.Element {
  return (
    <>
      <ChevronDown
        className={cn('size-3 shrink-0 transition-transform', isCollapsed && '-rotate-90')}
      />
      {isCollapsed ? (
        <Folder className="size-3 shrink-0" />
      ) : (
        <FolderOpen className="size-3 shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">{name}</span>
    </>
  )
}
