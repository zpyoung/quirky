import React, { useEffect, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronsUpDown, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { hostLacksTagSupport } from '@/components/sidebar/worktree-tags/created-workspace-tags'
import {
  refreshTagCatalog,
  useMergedTagCatalog
} from '@/components/sidebar/worktree-tags/tag-catalog-store'
import { TagChip, type TagChipValue } from '@/components/sidebar/worktree-tags/TagChip'
import { tagColorVar } from '@/components/sidebar/worktree-tags/tag-color-tokens'
import type { TagParent } from '@/components/sidebar/worktree-tags/use-tag-targets'
import { useInheritedTagIndex } from '@/components/sidebar/worktree-tags/use-inherited-tag-index'
import { useTagChipValues } from '@/components/sidebar/worktree-tags/WorktreeCardTagChips'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { getRepoExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import {
  TAG_NAME_MAX,
  isValidTagName,
  normalizeTagName
} from '../../../../shared/worktree-tags/worktree-tag-types'
import { COMBOBOX_POPOVER_SURFACE } from './type-ahead-combobox-styles'

type ComposerTagsPickerProps = {
  value: readonly string[]
  onChange: (tags: string[]) => void
  /** The host that will create the workspace, and so owns the assigned tags. */
  executionHostId?: ExecutionHostId | null
  parent?: TagParent | null
  disabled?: boolean
}

type TagOption = TagChipValue & { key: string }

/** Tags to assign as the workspace is created. Names stay local until its host resolves them. */
export function ComposerTagsPicker({
  value,
  onChange,
  executionHostId,
  parent = null,
  disabled = false
}: ComposerTagsPickerProps): React.JSX.Element {
  // Why: subscribe so translate() copy refreshes on language change without a remount.
  useTranslation()
  const [open, setOpen] = useState(false)
  const idPrefix = useId()
  const labelId = `${idPrefix}label`
  const valueId = `${idPrefix}value`
  const unsupported = useAppStore((state) => hostLacksTagSupport(state, executionHostId))
  const catalog = useMergedTagCatalog()
  const chosen = useMemo(
    () =>
      value.map((name): TagOption => {
        const key = normalizeTagName(name)
        const known = catalog.find((tag) => tag.key === key)
        return known ?? { key, name, color: null }
      }),
    [catalog, value]
  )

  // Why: the portaled popover would otherwise outlive a trigger the collapsed drawer hides.
  if (open && (disabled || unsupported)) {
    setOpen(false)
  }

  const toggle = (option: TagOption): void => {
    const others = value.filter((name) => normalizeTagName(name) !== option.key)
    onChange(others.length === value.length ? [...value, option.name] : others)
  }

  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block text-xs font-medium text-muted-foreground">
        {translate('auto.components.ComposerTagsPicker.label', 'Tags')}
      </span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-labelledby={`${labelId} ${valueId}`}
            disabled={disabled || unsupported}
            className="h-auto min-h-9 w-full justify-between border-input px-3 py-1.5 text-sm font-normal text-foreground focus:border-ring focus:ring-[3px] focus:ring-ring/50"
          >
            <span id={valueId} className="flex min-w-0 flex-wrap items-center gap-1">
              {chosen.length > 0
                ? chosen.map((tag) => <TagChip key={tag.key} tag={tag} />)
                : translate('auto.components.ComposerTagsPicker.none', 'No tags')}
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className={cn(
            'flex w-[var(--radix-popover-trigger-width)] min-w-[17rem] flex-col p-0',
            COMBOBOX_POPOVER_SURFACE
          )}
          // Why: Radix would focus the content wrapper; the search box is the real target.
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            const content = event.currentTarget
            if (content instanceof HTMLElement) {
              content.querySelector<HTMLInputElement>('[data-slot="command-input"]')?.focus()
            }
          }}
        >
          <ComposerTagOptionList catalog={catalog} chosen={chosen} onToggle={toggle} />
        </PopoverContent>
      </Popover>
      <InheritedTagsHint chosen={value} parent={parent} />
      {unsupported ? (
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <p>
            {translate(
              'auto.components.sidebar.worktreeTagActions.unsupportedHost',
              'This workspace’s host doesn’t support tags yet.'
            )}
          </p>
          {value.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              onClick={() => onChange([])}
            >
              {translate('auto.components.ComposerTagsPicker.clear', 'Clear tags')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** Tags the workspace matches without choosing them, so nobody adds them a second time. */
function InheritedTagsHint({
  chosen,
  parent
}: {
  chosen: readonly string[]
  parent: TagParent | null
}): React.JSX.Element | null {
  const index = useInheritedTagIndex()
  const names = useMemo(() => {
    const inherited =
      parent?.kind === 'project'
        ? index.inheritedFromProject(parent.repo)
        : parent?.kind === 'project-group'
          ? index.inheritedFromGroup(parent.group.id, getRepoExecutionHostId(parent.group))
          : []
    const chosenKeys = new Set(chosen.map(normalizeTagName))
    return inherited
      .map((tag) => tag.name)
      .filter((name) => !chosenKeys.has(normalizeTagName(name)))
  }, [chosen, index, parent])
  const chips = useTagChipValues(names)
  if (chips.length === 0) {
    return null
  }
  return (
    <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
      <span>
        {translate(
          'auto.components.ComposerTagsPicker.inherited',
          'Inherited from its project or group:'
        )}
      </span>
      {chips.map((tag) => (
        <TagChip key={tag.name} tag={tag} />
      ))}
    </div>
  )
}

function ComposerTagOptionList({
  catalog,
  chosen,
  onToggle
}: {
  catalog: readonly TagOption[]
  chosen: readonly TagOption[]
  onToggle: (option: TagOption) => void
}): React.JSX.Element {
  const [search, setSearch] = useState('')
  useEffect(() => {
    void refreshTagCatalog()
  }, [])
  const chosenKeys = new Set(chosen.map((tag) => tag.key))
  const catalogKeys = new Set(catalog.map((tag) => tag.key))
  const options = [...chosen.filter((tag) => !catalogKeys.has(tag.key)), ...catalog]
  const needle = normalizeTagName(search)
  const matches = options.filter((tag) => tag.key.includes(needle))
  const name = search.trim()
  const canCreate = isValidTagName(name) && !options.some((tag) => tag.key === needle)

  const select = (option: TagOption): void => {
    onToggle(option)
    setSearch('')
  }

  return (
    <Command shouldFilter={false}>
      <CommandInput
        value={search}
        onValueChange={setSearch}
        placeholder={translate(
          'auto.components.sidebar.TagsPopover.searchPlaceholder',
          'Search or create a tag'
        )}
        aria-label={translate('auto.components.sidebar.TagsPopover.searchLabel', 'Search tags')}
      />
      <CommandList className="scrollbar-sleek max-h-56 p-1">
        {matches.map((tag) => (
          <CommandItem
            key={tag.key}
            value={`tag:${tag.key}`}
            data-checked={chosenKeys.has(tag.key)}
            onSelect={() => select(tag)}
          >
            <Check
              className={cn('size-3.5 shrink-0', !chosenKeys.has(tag.key) && 'opacity-0')}
              aria-hidden
            />
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: tagColorVar(tag.color) }}
            />
            <span className="min-w-0 truncate">{tag.name}</span>
            {chosenKeys.has(tag.key) ? (
              <span className="sr-only">
                {translate('auto.components.ComposerTagsPicker.chosen', 'Selected')}
              </span>
            ) : null}
          </CommandItem>
        ))}
        {canCreate ? (
          <CommandItem
            value={`create:${needle}`}
            onSelect={() => select({ key: needle, name, color: null })}
          >
            <Plus className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">
              {translate('auto.components.sidebar.TagsPopover.create', 'Create “{{name}}”', {
                name
              })}
            </span>
          </CommandItem>
        ) : null}
        {matches.length === 0 && !canCreate ? (
          <p className="px-2 py-1.5 text-[11px] text-muted-foreground">
            {name.length > TAG_NAME_MAX
              ? translate(
                  'auto.components.sidebar.worktreeTagActions.invalidName',
                  'Tag names need 1 to {{max}} characters.',
                  { max: TAG_NAME_MAX }
                )
              : translate('auto.components.sidebar.TagsPopover.empty', 'No tags yet')}
          </p>
        ) : null}
      </CommandList>
    </Command>
  )
}
