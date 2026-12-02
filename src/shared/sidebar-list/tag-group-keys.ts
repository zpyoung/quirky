import { normalizeTagName } from '../worktree-tags/worktree-tag-types'

/** Why a prefix other than `tag:`: a tag may itself be named "untagged". */
export const UNTAGGED_GROUP_KEY = 'tags:untagged'

export type TagBucket = {
  key: string
  /** The tag's display name; null for the Untagged bucket, which each client names itself. */
  label: string | null
}

export function getTagGroupKey(name: string): string {
  return `tag:${normalizeTagName(name)}`
}

/**
 * The buckets a row with these tags is listed under: one per distinct tag by normalized name, or
 * Untagged when it has none. A row whose host reports no tags (undefined) is untagged here.
 */
export function getTagBuckets(tags: readonly string[] | undefined): TagBucket[] {
  const buckets = new Map<string, TagBucket>()
  for (const name of tags ?? []) {
    const key = getTagGroupKey(name)
    if (normalizeTagName(name) && !buckets.has(key)) {
      buckets.set(key, { key, label: name.trim() })
    }
  }
  return buckets.size > 0 ? [...buckets.values()] : [{ key: UNTAGGED_GROUP_KEY, label: null }]
}

/** Tag sections by display name, with Untagged last. */
export function compareTagBuckets(left: TagBucket, right: TagBucket): number {
  if (left.label === null || right.label === null) {
    return left.label === right.label ? 0 : left.label === null ? 1 : -1
  }
  return left.label.localeCompare(right.label) || left.key.localeCompare(right.key)
}
