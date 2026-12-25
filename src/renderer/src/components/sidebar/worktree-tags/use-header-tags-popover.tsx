import React, { useRef, useState } from 'react'
import { Tag } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { stopRepoHeaderMenuEvent } from '../worktree-list/rows/header-event-guards'
import { TagsPopover } from './TagsPopover'
import type { TagParent } from './use-tag-targets'

/**
 * The Tags… item of a project or group header menu, and the popover it opens. The popover waits for
 * the menu to give up focus, which would otherwise pull it back out of the search box.
 */
export function useHeaderTagsPopover(subject: TagParent | null): {
  triggerRef: React.RefObject<HTMLButtonElement | null>
  menuItem: React.JSX.Element | null
  onCloseAutoFocus: (event: Event) => void
  popover: React.JSX.Element | null
} {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const requestedRef = useRef(false)
  const [opened, setOpened] = useState<{ anchorRect: DOMRect; subject: TagParent } | null>(null)
  return {
    triggerRef,
    menuItem: subject ? (
      <DropdownMenuItem
        onSelect={() => {
          requestedRef.current = true
        }}
      >
        <Tag className="size-3.5" />
        {translate('auto.components.sidebar.WorktreeContextMenu.tags', 'Tags…')}
      </DropdownMenuItem>
    ) : null,
    onCloseAutoFocus: (event) => {
      const trigger = triggerRef.current
      if (!requestedRef.current || !trigger || !subject) {
        return
      }
      requestedRef.current = false
      event.preventDefault()
      setOpened({ anchorRect: trigger.getBoundingClientRect(), subject })
    },
    popover: opened ? (
      // Why: portals bubble through React, and the header folds or drags on what reaches it.
      <div
        className="contents"
        onPointerDown={stopRepoHeaderMenuEvent}
        onMouseDown={stopRepoHeaderMenuEvent}
        onClick={stopRepoHeaderMenuEvent}
        onKeyDown={stopRepoHeaderMenuEvent}
      >
        <TagsPopover
          open
          onOpenChange={(open) => {
            if (!open) {
              setOpened(null)
            }
          }}
          anchorRect={opened.anchorRect}
          subject={opened.subject}
        />
      </div>
    ) : null
  }
}
