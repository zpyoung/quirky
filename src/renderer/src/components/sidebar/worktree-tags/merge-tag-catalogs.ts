import {
  normalizeTagName,
  type WorktreeTag,
  type WorktreeTagColor
} from '../../../../../shared/worktree-tags/worktree-tag-types'

export const LOCAL_TAG_HOST_KEY = 'local'

export type HostTagCatalog = {
  /** `local` for this app's own host, otherwise a paired server's environment id. */
  hostKey: string
  tags: readonly WorktreeTag[]
}

/** One tag across every connected host, keyed by its normalized name. */
export type MergedTag = {
  key: string
  name: string
  color: WorktreeTagColor | null
  createdAt: number
  hostKeys: string[]
}

/**
 * The desktop's view of the tag list: hosts own their tags, the desktop joins them by normalized
 * name. This app's own host wins on casing and color, so a recolor made here reads the same
 * everywhere; otherwise the first host to name a tag decides.
 */
export function mergeTagCatalogs(catalogs: readonly HostTagCatalog[]): MergedTag[] {
  const ordered = [...catalogs].sort(
    (left, right) =>
      Number(right.hostKey === LOCAL_TAG_HOST_KEY) - Number(left.hostKey === LOCAL_TAG_HOST_KEY)
  )
  const merged = new Map<string, MergedTag>()
  for (const catalog of ordered) {
    for (const tag of catalog.tags) {
      const key = normalizeTagName(tag.name)
      const existing = merged.get(key)
      if (existing) {
        existing.hostKeys.push(catalog.hostKey)
        existing.createdAt = Math.min(existing.createdAt, tag.createdAt)
        continue
      }
      merged.set(key, {
        key,
        name: tag.name,
        color: tag.color,
        createdAt: tag.createdAt,
        hostKeys: [catalog.hostKey]
      })
    }
  }
  return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name))
}
