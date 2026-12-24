import { psRowNeedsYouReasons } from '../../../src/shared/workspace-view/ps-row-needs-you'
import type { Section, Worktree } from './workspace-list-types'

export function countNeedsYouRows(rows: readonly Worktree[]): number {
  return rows.filter((row) => psRowNeedsYouReasons(row).length > 0).length
}

/** The sections cut to the rows that need the user, each tagged with why; empty sections drop. */
export function narrowSectionsToNeedsYou(sections: readonly Section[]): Section[] {
  return sections.flatMap((section) => {
    const data = section.data.flatMap((row) => {
      const reasons = psRowNeedsYouReasons(row)
      return reasons.length > 0 ? [{ ...row, needsYouReasons: reasons }] : []
    })
    return data.length > 0
      ? [{ ...section, data, count: section.count === undefined ? undefined : data.length }]
      : []
  })
}
