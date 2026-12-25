import { normalizeTagName } from './worktree-tag-types'

type JoinedTag<Host, Tag> = {
  key: string
  /** The host whose casing and color the joined tag takes. */
  tag: Tag
  holders: { host: Host; tag: Tag }[]
}

/**
 * Hosts own their tags; each client joins them by normalized name. The client's own host wins on
 * casing and color, so a recolor made there reads the same everywhere; otherwise the first host to
 * name a tag decides.
 */
export function joinTagsByName<Host, Tag extends { name: string }>(
  catalogs: readonly { host: Host; tags: readonly Tag[] }[],
  ownHost: Host
): JoinedTag<Host, Tag>[] {
  const ordered = [...catalogs].sort(
    (left, right) => Number(right.host === ownHost) - Number(left.host === ownHost)
  )
  const joined = new Map<string, JoinedTag<Host, Tag>>()
  for (const { host, tags } of ordered) {
    for (const tag of tags) {
      const key = normalizeTagName(tag.name)
      const existing = joined.get(key)
      if (existing) {
        existing.holders.push({ host, tag })
      } else {
        joined.set(key, { key, tag, holders: [{ host, tag }] })
      }
    }
  }
  return [...joined.values()].sort((left, right) => left.tag.name.localeCompare(right.tag.name))
}
