import React, { useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import {
  isValidTagName,
  normalizeTagName,
  type WorktreeTagColor
} from '../../../../../shared/worktree-tags/worktree-tag-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  assignTagsToWorktrees,
  createTag,
  useMergedTagCatalog,
  worktreeSupportsTags,
  type TagWriteResult
} from './tag-catalog-store'
import { tagColorVar } from './tag-color-tokens'
import { TagSwatchRow } from './TagSwatchRow'
import { describeTagWriteFailure, useLiveWorktrees } from './use-worktree-tag-actions'

type TagsPopoverProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Where the popover points: the card for one worktree, the Tag button for a selection. */
  anchorRect: DOMRect | null
  worktrees: readonly Worktree[]
}

type TagCheckState = boolean | 'indeterminate'

function reportFailure(result: TagWriteResult): void {
  if (!result.ok) {
    toast.error(describeTagWriteFailure(result))
  }
}

function checkStateFor(worktrees: readonly Worktree[], key: string): TagCheckState {
  const holders = worktrees.filter((worktree) =>
    (worktree.tags ?? []).some((name) => normalizeTagName(name) === key)
  ).length
  if (holders === 0) {
    return false
  }
  return holders === worktrees.length ? true : 'indeterminate'
}

/**
 * Tags for one worktree or a selection. A tag some of the selection carries shows mixed, and
 * checking it tags all of them. Rows on a host without tag support are left out.
 */
export function TagsPopover({
  open,
  onOpenChange,
  anchorRect,
  worktrees
}: TagsPopoverProps): React.JSX.Element | null {
  const virtualAnchorRef = useMemo(
    () => (anchorRect ? { current: { getBoundingClientRect: () => anchorRect } } : undefined),
    [anchorRect]
  )
  if (!anchorRect) {
    return null
  }
  return (
    <Popover modal open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={virtualAnchorRef} />
      <PopoverContent
        align="start"
        side="right"
        sideOffset={8}
        collisionPadding={8}
        className="w-64"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.querySelector<HTMLInputElement>('input')?.focus()
          }
        }}
      >
        <div className="flex flex-col gap-2">
          <TagsPopoverBody worktrees={worktrees} />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function TagsPopoverBody({ worktrees }: { worktrees: readonly Worktree[] }): React.JSX.Element {
  const live = useLiveWorktrees(worktrees)
  const taggable = useMemo(() => live.filter(worktreeSupportsTags), [live])
  const catalog = useMergedTagCatalog()
  const [query, setQuery] = useState('')
  const [newColor, setNewColor] = useState<WorktreeTagColor | null>(null)
  const busyRef = useRef(false)
  const trimmed = query.trim()
  const needle = normalizeTagName(query)
  const visible = catalog.filter((tag) => tag.key.includes(needle))
  const canCreate =
    isValidTagName(trimmed) && !catalog.some((tag) => tag.key === normalizeTagName(trimmed))
  const skipped = live.length - taggable.length

  const run = async (task: () => Promise<TagWriteResult>): Promise<void> => {
    if (busyRef.current) {
      return
    }
    busyRef.current = true
    try {
      reportFailure(await task())
    } finally {
      busyRef.current = false
    }
  }

  const toggle = (name: string, state: TagCheckState): void => {
    void run(() =>
      assignTagsToWorktrees(taggable, state === true ? { removeTags: [name] } : { addTags: [name] })
    )
  }

  const create = (): void => {
    if (!canCreate) {
      return
    }
    void run(async () => {
      const created = await createTag(trimmed, newColor)
      if (!created.ok) {
        return created
      }
      setQuery('')
      setNewColor(null)
      return assignTagsToWorktrees(taggable, { addTags: [trimmed] })
    })
  }

  return (
    <>
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            create()
          }
        }}
        placeholder={translate(
          'auto.components.sidebar.TagsPopover.searchPlaceholder',
          'Search or create a tag'
        )}
        aria-label={translate('auto.components.sidebar.TagsPopover.searchLabel', 'Search tags')}
      />
      <div className="scrollbar-sleek max-h-56 overflow-y-auto">
        {visible.map((tag) => {
          const state = checkStateFor(taggable, tag.key)
          return (
            <label
              key={tag.key}
              className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[12px] hover:bg-accent"
            >
              <Checkbox
                checked={state}
                onCheckedChange={() => toggle(tag.name, state)}
                disabled={taggable.length === 0}
              />
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: tagColorVar(tag.color) }}
              />
              <span className="min-w-0 truncate">{tag.name}</span>
            </label>
          )
        })}
        {visible.length === 0 && !canCreate ? (
          <div className="px-1.5 py-1 text-[11px] text-muted-foreground">
            {translate('auto.components.sidebar.TagsPopover.empty', 'No tags yet')}
          </div>
        ) : null}
      </div>
      {canCreate ? (
        <div className="flex flex-col gap-1.5 border-t border-border pt-2">
          <button
            type="button"
            onClick={create}
            disabled={taggable.length === 0}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[12px] hover:bg-accent disabled:opacity-50"
          >
            <Plus className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">
              {translate('auto.components.sidebar.TagsPopover.create', 'Create “{{name}}”', {
                name: trimmed
              })}
            </span>
          </button>
          <div className="px-1.5">
            <TagSwatchRow value={newColor} onChange={setNewColor} />
          </div>
        </div>
      ) : null}
      {skipped > 0 ? (
        <div className="border-t border-border pt-2 text-[11px] text-muted-foreground">
          {skipped === 1
            ? translate(
                'auto.components.sidebar.TagsPopover.skippedHosts_one',
                '{{count}} workspace is on a host without tag support and is left out.',
                { count: skipped }
              )
            : translate(
                'auto.components.sidebar.TagsPopover.skippedHosts_other',
                '{{count}} workspaces are on hosts without tag support and are left out.',
                { count: skipped }
              )}
        </div>
      ) : null}
    </>
  )
}
