import React, { useState } from 'react'
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { KEEP_LIST_SELECTION_ATTRIBUTE } from '@/hooks/use-list-multi-selection'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import type { WorktreeTagColor } from '../../../../../shared/worktree-tags/worktree-tag-types'
import type { MergedTag } from './merge-tag-catalogs'
import { TagSwatchRow } from './TagSwatchRow'

type TagRowMenuProps = {
  tag: MergedTag
  onRename: () => void
  onRecolor: (color: WorktreeTagColor | null) => void
  onDelete: () => void
}

const MENU_ITEM_CLASS =
  'flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px] outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50'

/** The edit control at the end of a tag row: rename, recolor or delete that tag everywhere. */
export function TagRowMenu({
  tag,
  onRename,
  onRecolor,
  onDelete
}: TagRowMenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <span className="shrink-0 opacity-0 focus-within:opacity-100 group-hover/tag-row:opacity-100 has-[[data-state=open]]:opacity-100">
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={translate('auto.components.sidebar.TagRowMenu.edit', 'Edit tag {{name}}', {
              name: tag.name
            })}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        </PopoverTrigger>
      </span>
      <PopoverContent align="end" side="bottom" className="w-52" {...KEEP_LIST_SELECTION_ATTRIBUTE}>
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            className={MENU_ITEM_CLASS}
            onClick={() => {
              setOpen(false)
              onRename()
            }}
          >
            <Pencil className="size-3.5 shrink-0" aria-hidden />
            {translate('auto.components.sidebar.TagRowMenu.rename', 'Rename…')}
          </button>
          <div className="flex flex-col gap-1 px-1.5 py-1">
            <span className="text-[11px] text-muted-foreground">
              {translate('auto.components.sidebar.TagRowMenu.color', 'Color')}
            </span>
            <TagSwatchRow
              value={tag.color}
              onChange={(color) => {
                setOpen(false)
                onRecolor(color)
              }}
            />
          </div>
          <button
            type="button"
            className={`${MENU_ITEM_CLASS} text-destructive`}
            onClick={() => {
              setOpen(false)
              onDelete()
            }}
          >
            <Trash2 className="size-3.5 shrink-0" aria-hidden />
            {translate('auto.components.sidebar.TagRowMenu.delete', 'Delete…')}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
