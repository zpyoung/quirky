import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { KEEP_LIST_SELECTION_ATTRIBUTE } from '@/hooks/use-list-multi-selection'
import { translate } from '@/i18n/i18n'
import {
  TAG_NAME_MAX,
  isValidTagName,
  normalizeTagName,
  type WorktreeTagColor,
  type WorktreeTagMutation
} from '../../../../../shared/worktree-tags/worktree-tag-types'
import { inheritedSourceLabel } from './inherited-source-label'
import {
  createTag,
  deleteTag,
  refreshTagCatalog,
  recolorTag,
  renameTag,
  useMergedTagCatalog,
  type TagWriteResult
} from './tag-catalog-store'
import { tagColorVar } from './tag-color-tokens'
import { TagDeleteDialog } from './TagDeleteDialog'
import { TagRowMenu } from './TagRowMenu'
import { TagSwatchRow } from './TagSwatchRow'
import { describeTagWriteFailure } from './tag-write-failure-message'
import { useTagTargets, type TagSubject, type TagTarget } from './use-tag-targets'

type TagsPopoverProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Where the popover points: the card or header tagged, the Tag button for a selection. */
  anchorRect: DOMRect | null
  subject: TagSubject
}

type TagCheckState = boolean | 'indeterminate'

function reportFailure(result: TagWriteResult): void {
  if (!result.ok) {
    toast.error(describeTagWriteFailure(result))
  }
}

function checkStateFor(targets: readonly TagTarget[], key: string): TagCheckState {
  const holders = targets.filter((target) =>
    (target.tags ?? []).some((name) => normalizeTagName(name) === key)
  ).length
  if (holders === 0) {
    return false
  }
  return holders === targets.length ? true : 'indeterminate'
}

/** Said only when every target has the tag from above, so an unchecked box is not read as absent. */
function inheritedLabelFor(targets: readonly TagTarget[], key: string): string | null {
  const sources = targets.flatMap(
    (target) => target.inherited.find((tag) => normalizeTagName(tag.name) === key)?.source ?? []
  )
  return sources.length === targets.length ? inheritedSourceLabel(sources) : null
}

function skippedMessage(subject: TagSubject, count: number): string {
  if (subject.kind !== 'workspaces') {
    return count === 1
      ? translate(
          'auto.components.sidebar.TagsPopover.skippedProjectHosts_one',
          '{{count}} host can’t tag projects or groups yet and is left out. Update Quirky there.',
          { count }
        )
      : translate(
          'auto.components.sidebar.TagsPopover.skippedProjectHosts_other',
          '{{count}} hosts can’t tag projects or groups yet and are left out. Update Quirky there.',
          { count }
        )
  }
  return count === 1
    ? translate(
        'auto.components.sidebar.TagsPopover.skippedHosts_one',
        '{{count}} workspace is on a host without tag support and is left out.',
        { count }
      )
    : translate(
        'auto.components.sidebar.TagsPopover.skippedHosts_other',
        '{{count}} workspaces are on hosts without tag support and are left out.',
        { count }
      )
}

async function assignToAll(
  targets: readonly TagTarget[],
  change: WorktreeTagMutation
): Promise<TagWriteResult> {
  const results = await Promise.all(targets.map((target) => target.assign(change)))
  return results.find((result) => !result.ok) ?? { ok: true }
}

/**
 * Tags for a worktree, a selection, a project or a project group. The checks show what each holds
 * itself: a tag only some of them hold shows mixed, and checking it tags all of them. Records on a
 * host without tag support are left out.
 */
export function TagsPopover({
  open,
  onOpenChange,
  anchorRect,
  subject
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
        {...KEEP_LIST_SELECTION_ATTRIBUTE}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.querySelector<HTMLInputElement>('input')?.focus()
          }
        }}
      >
        <div className="flex flex-col gap-2">
          <TagsPopoverBody subject={subject} />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function TagsPopoverBody({ subject }: { subject: TagSubject }): React.JSX.Element {
  const targets = useTagTargets(subject)
  const taggable = useMemo(() => targets.filter((target) => target.tags !== undefined), [targets])
  const catalog = useMergedTagCatalog()
  const [query, setQuery] = useState('')
  const [newColor, setNewColor] = useState<WorktreeTagColor | null>(null)
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const busyRef = useRef(false)
  useEffect(() => {
    void refreshTagCatalog()
  }, [])
  const trimmed = query.trim()
  const needle = normalizeTagName(query)
  const visible = catalog.filter((tag) => tag.key.includes(needle))
  const canCreate =
    isValidTagName(trimmed) && !catalog.some((tag) => tag.key === normalizeTagName(trimmed))
  const skipped = targets.length - taggable.length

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
      assignToAll(taggable, state === true ? { removeTags: [name] } : { addTags: [name] })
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
      return assignToAll(taggable, { addTags: [trimmed] })
    })
  }

  const commitRename = (currentName: string): void => {
    const value = renaming?.value.trim() ?? ''
    setRenaming(null)
    if (value === currentName) {
      return
    }
    void run(() => renameTag(currentName, value))
  }

  return (
    <>
      <TagDeleteDialog
        name={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={(name) => {
          setPendingDelete(null)
          void run(() => deleteTag(name))
        }}
      />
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
          const inheritedLabel = inheritedLabelFor(taggable, tag.key)
          if (renaming?.key === tag.key) {
            const mergesInto = catalog.some(
              (other) => other.key !== tag.key && other.key === normalizeTagName(renaming.value)
            )
            return (
              <div key={tag.key} className="flex flex-col gap-1 px-1.5 py-1">
                <Input
                  autoFocus
                  value={renaming.value}
                  maxLength={TAG_NAME_MAX}
                  onChange={(event) => setRenaming({ key: tag.key, value: event.target.value })}
                  onFocus={(event) => event.target.select()}
                  onBlur={() => setRenaming(null)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitRename(tag.name)
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      event.stopPropagation()
                      setRenaming(null)
                    }
                  }}
                  aria-label={translate(
                    'auto.components.sidebar.TagsPopover.renameLabel',
                    'New name for {{name}}',
                    { name: tag.name }
                  )}
                />
                {mergesInto ? (
                  <span className="text-[11px] text-muted-foreground">
                    {translate(
                      'auto.components.sidebar.TagsPopover.renameMerges',
                      'Matches an existing tag, so the two merge and keep that tag’s color.'
                    )}
                  </span>
                ) : null}
              </div>
            )
          }
          return (
            <div
              key={tag.key}
              className="group/tag-row flex items-center gap-1 rounded-md hover:bg-accent"
            >
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 py-1 text-[12px]">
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
                {inheritedLabel ? (
                  <span className="ml-auto min-w-0 max-w-1/2 shrink-0 truncate text-[11px] text-muted-foreground">
                    {inheritedLabel}
                  </span>
                ) : null}
              </label>
              <TagRowMenu
                tag={tag}
                onRename={() => setRenaming({ key: tag.key, value: tag.name })}
                onRecolor={(color) => void run(() => recolorTag(tag.name, color))}
                onDelete={() => setPendingDelete(tag.name)}
              />
            </div>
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
          {skippedMessage(subject, skipped)}
        </div>
      ) : null}
    </>
  )
}
