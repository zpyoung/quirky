import React from 'react'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { normalizeTagName } from '../../../../../shared/worktree-tags/worktree-tag-types'
import type { WorkspaceViewEditor } from '../workspace-views/use-workspace-view-editor'
import { refreshTagCatalog, useMergedTagCatalog } from './tag-catalog-store'
import { tagColorVar } from './tag-color-tokens'

function tagFilterValueLabel(names: readonly string[]): string {
  if (names.length === 0) {
    return translate('auto.components.sidebar.TagsFilterMenuItem.any', 'Any')
  }
  if (names.length === 1) {
    return names[0]
  }
  return translate('auto.components.sidebar.TagsFilterMenuItem.count_other', '{{count}} tags', {
    count: names.length
  })
}

/** The status board's menu has a search box, and a passing pointer would take the focus out of it. */
function keepFocusWhileTyping(event: React.PointerEvent<HTMLElement>): void {
  const focused = document.activeElement
  if (
    focused instanceof HTMLInputElement &&
    event.currentTarget.closest('[role="menu"]')?.contains(focused)
  ) {
    event.preventDefault()
  }
}

/** Filter › Tags: every tag across connected hosts; a row passes when it carries any checked one. */
export function TagsFilterMenuItem({
  editor,
  preserveWorkspaceBoardOpen
}: {
  editor: WorkspaceViewEditor
  preserveWorkspaceBoardOpen: boolean
}): React.JSX.Element {
  const catalog = useMergedTagCatalog()
  const selected = new Set(editor.filters.tags.map(normalizeTagName))
  const selectedNames = catalog.filter((tag) => selected.has(tag.key)).map((tag) => tag.name)

  const toggle = (key: string, checked: boolean): void => {
    const next = new Set(selected)
    if (checked) {
      next.add(key)
    } else {
      next.delete(key)
    }
    editor.patchFilters({ tags: [...next] })
  }

  return (
    <DropdownMenuSub
      onOpenChange={(open) => {
        if (open) {
          void refreshTagCatalog()
        }
      }}
    >
      <DropdownMenuSubTrigger
        onPointerMove={keepFocusWhileTyping}
        onPointerLeave={keepFocusWhileTyping}
      >
        <span className="flex flex-1 items-center justify-between gap-3">
          <span>{translate('auto.components.sidebar.TagsFilterMenuItem.tags', 'Tags')}</span>
          <span className="min-w-0 truncate text-[11px] font-medium text-muted-foreground">
            {tagFilterValueLabel(selectedNames)}
          </span>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="max-h-72 w-56"
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        {catalog.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
            {translate(
              'auto.components.sidebar.TagsFilterMenuItem.empty',
              'No tags yet. Add one from a workspace’s menu.'
            )}
          </div>
        ) : (
          catalog.map((tag) => (
            <DropdownMenuCheckboxItem
              key={tag.key}
              checked={selected.has(tag.key)}
              onCheckedChange={(checked) => toggle(tag.key, checked === true)}
              onSelect={(event) => event.preventDefault()}
            >
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: tagColorVar(tag.color) }}
              />
              <span className="min-w-0 truncate">{tag.name}</span>
            </DropdownMenuCheckboxItem>
          ))
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
