import React, { useMemo } from 'react'
import { normalizeTagName } from '../../../../../shared/worktree-tags/worktree-tag-types'
import { useMergedTagCatalog } from './tag-catalog-store'
import { TagChipRow } from './TagChipRow'
import type { TagChipValue } from './TagChip'

/** Tag names with the color the merged catalog gives each; a name the catalog lacks reads grey. */
export function useTagChipValues(tagNames: readonly string[]): TagChipValue[] {
  const catalog = useMergedTagCatalog()
  return useMemo(
    () =>
      tagNames.map((name) => ({
        name,
        color: catalog.find((tag) => tag.key === normalizeTagName(name))?.color ?? null
      })),
    [catalog, tagNames]
  )
}

/** The tag chips a card shows on its title line. */
export function WorktreeCardTagChips({
  tagNames
}: {
  tagNames: readonly string[]
}): React.JSX.Element | null {
  return <TagChipRow tags={useTagChipValues(tagNames)} />
}
