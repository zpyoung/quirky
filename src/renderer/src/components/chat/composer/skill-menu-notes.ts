import { isCatalogSkill, type ComposerCommand } from './composer-commands'
import type { Suggestion } from './SuggestionList'

/** What the `/` menu says about its skills beside the rows. */
export type SkillMenuNotes = {
  pickToUse: boolean
  pickToUseReason: 'engine' | 'cli-version'
  clash: boolean
  pendingAdded: string[]
  pendingRemoved: string[]
}

/**
 * The notes to show with the skill rows now visible, or null when there are no skill rows or
 * nothing to say. Pending changes come from every catalog row, because a skill that arrives at
 * the next start has no row to show it.
 */
export function skillMenuNotes(
  commands: readonly ComposerCommand[],
  items: readonly Suggestion[]
): SkillMenuNotes | null {
  const rows = items.filter((item) => item.source === 'skill')
  if (rows.length === 0) {
    return null
  }
  const pending = commands.filter(isCatalogSkill)
  const notes: SkillMenuNotes = {
    pickToUse: rows.some((row) => row.pickToUse === true),
    pickToUseReason: rows.some(
      (row) => row.pickToUse === true && row.pickToUseReason === 'cli-version'
    )
      ? 'cli-version'
      : 'engine',
    clash: rows.some((row) => row.clash !== undefined),
    pendingAdded: pending.filter((row) => row.pending === 'added').map((row) => row.name),
    pendingRemoved: pending.filter((row) => row.pending === 'removed').map((row) => row.name)
  }
  return notes.pickToUse ||
    notes.clash ||
    notes.pendingAdded.length > 0 ||
    notes.pendingRemoved.length > 0
    ? notes
    : null
}
