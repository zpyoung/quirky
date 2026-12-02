export const WORKTREE_TAG_COLORS = [
  'red',
  'orange',
  'amber',
  'green',
  'teal',
  'blue',
  'purple',
  'pink'
] as const

/** A null color on a tag means grey. */
export type WorktreeTagColor = (typeof WORKTREE_TAG_COLORS)[number]

export type WorktreeTag = {
  /** Display name, keeping the casing it was first created with. */
  name: string
  color: WorktreeTagColor | null
  createdAt: number
}

export const TAG_NAME_MAX = 40

/** The identity key of a tag; display keeps the original casing. */
export function normalizeTagName(name: string): string {
  return name.trim().normalize('NFC').toLocaleLowerCase()
}

export function isValidTagName(name: string): boolean {
  const trimmed = name.trim()
  return trimmed.length > 0 && trimmed.length <= TAG_NAME_MAX
}

export function isWorktreeTagColor(value: unknown): value is WorktreeTagColor {
  return WORKTREE_TAG_COLORS.some((color) => color === value)
}

/** Thrown by the host as the message of a plain Error, which the RPC layer passes through as the code. */
export const WORKTREE_TAG_ERROR_CODES = ['tag_exists', 'invalid_tag_name', 'tag_not_found'] as const
export type WorktreeTagErrorCode = (typeof WORKTREE_TAG_ERROR_CODES)[number]

export function sortTagNames(names: readonly string[]): string[] {
  return [...names].sort((left, right) => left.localeCompare(right))
}

/** Assignment edits for one worktree or folder workspace. A name in both lists is removed. */
export type WorktreeTagMutation = { addTags?: string[]; removeTags?: string[] }
