import { joinTagsByName } from '../../../../../shared/worktree-tags/join-tags-by-name'
import type {
  WorktreeTag,
  WorktreeTagColor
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

/** The desktop's view of the tag list, with this app's own host as the one that decides. */
export function mergeTagCatalogs(catalogs: readonly HostTagCatalog[]): MergedTag[] {
  return joinTagsByName(
    catalogs.map(({ hostKey, tags }) => ({ host: hostKey, tags })),
    LOCAL_TAG_HOST_KEY
  ).map(({ key, tag, holders }) => ({
    key,
    name: tag.name,
    color: tag.color,
    createdAt: Math.min(...holders.map((holder) => holder.tag.createdAt)),
    hostKeys: holders.map((holder) => holder.host)
  }))
}
