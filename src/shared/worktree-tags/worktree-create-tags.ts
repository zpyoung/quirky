import { normalizeTagName } from './worktree-tag-types'

/** Requested tags a created workspace lacks. Hosts that predate create tags drop them silently. */
export function missingCreateTags(
  assigned: readonly string[] | undefined,
  requested: readonly string[]
): string[] {
  const held = new Set((assigned ?? []).map(normalizeTagName))
  return requested.filter((name) => !held.has(normalizeTagName(name)))
}
