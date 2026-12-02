import React, { useLayoutEffect, useRef, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { countVisibleTagChips } from './fold-tag-chips'
import { TagChip, type TagChipValue } from './TagChip'

const CHIP_GAP_PX = 4

function OverflowChip({ hidden }: { hidden: readonly TagChipValue[] }): React.JSX.Element {
  const names = hidden.map((tag) => tag.name).join(', ')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-tag-overflow=""
          className="inline-flex h-4 shrink-0 items-center rounded-[4px] bg-muted px-1 text-3xs font-medium leading-none text-muted-foreground"
        >
          <span aria-hidden>+{hidden.length}</span>
          <span className="sr-only">
            {hidden.length === 1
              ? translate(
                  'auto.components.sidebar.TagChipRow.moreTags_one',
                  '{{count}} more tag: {{names}}',
                  { count: hidden.length, names }
                )
              : translate(
                  'auto.components.sidebar.TagChipRow.moreTags_other',
                  '{{count}} more tags: {{names}}',
                  { count: hidden.length, names }
                )}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        <div className="flex max-w-56 flex-wrap gap-1">
          {hidden.map((tag) => (
            <TagChip key={tag.name} tag={tag} />
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * Chips on the title line. The row takes only the width the title leaves over, and a chip that does
 * not fit whole folds into +N, so the name is never pushed to an ellipsis by a chip.
 */
export function TagChipRow({ tags }: { tags: readonly TagChipValue[] }): React.JSX.Element | null {
  const rowRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [visibleCount, setVisibleCount] = useState(0)

  useLayoutEffect(() => {
    const row = rowRef.current
    const measure = measureRef.current
    if (!row || !measure) {
      return
    }
    const fold = (): void => {
      const chipWidths = [...measure.querySelectorAll<HTMLElement>('[data-tag-chip]')].map(
        (chip) => chip.getBoundingClientRect().width
      )
      const overflowChipWidth =
        measure.querySelector<HTMLElement>('[data-tag-overflow]')?.getBoundingClientRect().width ??
        0
      setVisibleCount(
        countVisibleTagChips({
          chipWidths,
          overflowChipWidth,
          availableWidth: row.clientWidth,
          gap: CHIP_GAP_PX
        })
      )
    }
    fold()
    const observer = new ResizeObserver(fold)
    observer.observe(row)
    return () => observer.disconnect()
  }, [tags])

  if (tags.length === 0) {
    return null
  }
  const visible = tags.slice(0, visibleCount)
  const hidden = tags.slice(visibleCount)

  return (
    <div
      ref={rowRef}
      data-tag-chip-row=""
      className="relative flex min-w-0 flex-1 items-center gap-1 overflow-hidden"
    >
      {visible.map((tag) => (
        <TagChip key={tag.name} tag={tag} />
      ))}
      {hidden.length > 0 ? <OverflowChip hidden={hidden} /> : null}
      <div
        ref={measureRef}
        aria-hidden
        className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center gap-1 whitespace-nowrap"
      >
        {tags.map((tag) => (
          <TagChip key={tag.name} tag={tag} />
        ))}
        <span
          data-tag-overflow=""
          className="inline-flex h-4 items-center rounded-[4px] px-1 text-3xs font-medium leading-none"
        >
          +{tags.length}
        </span>
      </div>
    </div>
  )
}
