import React from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import {
  WORKTREE_TAG_COLORS,
  type WorktreeTagColor
} from '../../../../../shared/worktree-tags/worktree-tag-types'
import { tagColorVar } from './tag-color-tokens'

function colorLabel(color: WorktreeTagColor | null): string {
  switch (color) {
    case null:
      return translate('auto.components.sidebar.TagSwatchRow.grey', 'Grey')
    case 'red':
      return translate('auto.components.sidebar.TagSwatchRow.red', 'Red')
    case 'orange':
      return translate('auto.components.sidebar.TagSwatchRow.orange', 'Orange')
    case 'amber':
      return translate('auto.components.sidebar.TagSwatchRow.amber', 'Amber')
    case 'green':
      return translate('auto.components.sidebar.TagSwatchRow.green', 'Green')
    case 'teal':
      return translate('auto.components.sidebar.TagSwatchRow.teal', 'Teal')
    case 'blue':
      return translate('auto.components.sidebar.TagSwatchRow.blue', 'Blue')
    case 'purple':
      return translate('auto.components.sidebar.TagSwatchRow.purple', 'Purple')
    case 'pink':
      return translate('auto.components.sidebar.TagSwatchRow.pink', 'Pink')
  }
}

const SWATCHES: readonly (WorktreeTagColor | null)[] = [null, ...WORKTREE_TAG_COLORS]

/** Grey plus the eight tag colors; the chosen one carries a check, so color is never the only cue. */
export function TagSwatchRow({
  value,
  onChange
}: {
  value: WorktreeTagColor | null
  onChange: (color: WorktreeTagColor | null) => void
}): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label={translate('auto.components.sidebar.TagSwatchRow.label', 'Tag color')}
      className="flex items-center gap-1.5"
    >
      {SWATCHES.map((color) => {
        const selected = color === value
        const label = colorLabel(color)
        return (
          <button
            key={color ?? 'grey'}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={label}
            title={label}
            onClick={() => onChange(color)}
            className={cn(
              'inline-flex size-5 items-center justify-center rounded-full border border-border/60 text-background outline-none transition-shadow',
              'focus-visible:ring-[3px] focus-visible:ring-ring/50',
              selected && 'ring-2 ring-ring ring-offset-1 ring-offset-popover'
            )}
            style={{ backgroundColor: tagColorVar(color) }}
          >
            {selected ? <Check className="size-3" aria-hidden /> : null}
          </button>
        )
      })}
    </div>
  )
}
