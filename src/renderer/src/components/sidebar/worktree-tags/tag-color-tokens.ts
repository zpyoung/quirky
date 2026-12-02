import type { WorktreeTagColor } from '../../../../../shared/worktree-tags/worktree-tag-types'

/** The theme token behind each of the 8 tag colors; grey (null) is the muted foreground. */
const TAG_COLOR_VARS = {
  red: 'var(--destructive)',
  orange: 'var(--chart-4)',
  amber: 'var(--chart-8)',
  green: 'var(--chart-5)',
  teal: 'var(--chart-3)',
  blue: 'var(--chart-1)',
  purple: 'var(--chart-2)',
  pink: 'var(--chart-6)'
} as const satisfies Record<WorktreeTagColor, string>

export function tagColorVar(color: WorktreeTagColor | null): string {
  return color ? TAG_COLOR_VARS[color] : 'var(--muted-foreground)'
}

/** A tag's tinted surface (about 18% of its color), for chips and swatch backdrops. */
export function tagColorTint(color: WorktreeTagColor | null): string {
  return `color-mix(in srgb, ${tagColorVar(color)} 18%, transparent)`
}
