import React from 'react'
import { cn } from '@/lib/utils'
import type { WorktreeTagColor } from '../../../../../shared/worktree-tags/worktree-tag-types'
import { tagColorTint, tagColorVar } from './tag-color-tokens'

export type TagChipValue = { name: string; color: WorktreeTagColor | null }

export function TagChip({
  tag,
  className,
  ...rest
}: { tag: TagChipValue } & React.ComponentProps<'span'>): React.JSX.Element {
  return (
    <span
      data-tag-chip=""
      className={cn(
        'inline-flex h-4 max-w-28 shrink-0 items-center gap-1 rounded-[4px] px-1 text-3xs font-medium leading-none text-foreground',
        className
      )}
      style={{ backgroundColor: tagColorTint(tag.color) }}
      {...rest}
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: tagColorVar(tag.color) }}
      />
      <span className="min-w-0 truncate">{tag.name}</span>
    </span>
  )
}
