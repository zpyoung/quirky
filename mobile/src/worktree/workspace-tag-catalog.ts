import {
  isValidTagName,
  normalizeTagName,
  type WorktreeTagColor
} from '../../../src/shared/worktree-tags/worktree-tag-types'
import type { TagEdit, TagHost } from './workspace-tag-edit'

export type HostTagCatalog = {
  host: TagHost
  tags: readonly { name: string; color: WorktreeTagColor | null }[]
}

/** One tag across the paired computer and its servers, joined by normalized name. */
export type CatalogTag = {
  key: string
  name: string
  color: WorktreeTagColor | null
  /** The hosts that hold it. */
  hosts: readonly TagHost[]
}

/** Tag colors by normalized name; a plain object, so a memoized row can compare it. */
export type TagColors = Readonly<Record<string, WorktreeTagColor | null>>

/** Joined as the desktop joins them: the paired computer decides casing and color. */
export function mergeHostTagCatalogs(catalogs: readonly HostTagCatalog[]): CatalogTag[] {
  const merged = new Map<string, CatalogTag>()
  const pairedFirst = [...catalogs].sort(
    (a, b) => Number(b.host === undefined) - Number(a.host === undefined)
  )
  for (const { host, tags } of pairedFirst) {
    for (const tag of tags) {
      const key = normalizeTagName(tag.name)
      const known = merged.get(key)
      merged.set(
        key,
        known ? { ...known, hosts: [...known.hosts, host] } : { key, ...tag, hosts: [host] }
      )
    }
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** A host's catalog after it took `edit`, ahead of the next read. */
export function withSettledTagEdit(
  catalogs: readonly HostTagCatalog[],
  edit: TagEdit
): HostTagCatalog[] {
  const key = normalizeTagName(edit.name)
  return catalogs.map((catalog) => {
    if (catalog.host !== edit.host) {
      return catalog
    }
    if (edit.kind === 'recolor') {
      return {
        ...catalog,
        tags: catalog.tags.map((tag) =>
          normalizeTagName(tag.name) === key ? { ...tag, color: edit.color } : tag
        )
      }
    }
    return !edit.assigned || catalog.tags.some((tag) => normalizeTagName(tag.name) === key)
      ? catalog
      : {
          ...catalog,
          tags: [...catalog.tags, { name: edit.name, color: edit.createColor ?? null }]
        }
  })
}

/** The catalog as it will read once waiting edits land, tags they create included. */
export function catalogWithPendingEdits(
  catalog: readonly CatalogTag[],
  pending: readonly TagEdit[]
): CatalogTag[] {
  const tags = new Map(catalog.map((tag) => [tag.key, tag]))
  for (const edit of pending) {
    const key = normalizeTagName(edit.name)
    const known = tags.get(key)
    if (edit.kind === 'recolor') {
      if (known) {
        tags.set(key, { ...known, color: edit.color })
      }
    } else if (edit.assigned && !known) {
      tags.set(key, { key, name: edit.name, color: edit.createColor ?? null, hosts: [] })
    }
  }
  return [...tags.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Every host a recolor must reach: the ones holding the tag, and any an edit is adding it to. */
export function hostsForRecolor(tag: CatalogTag, pending: readonly TagEdit[]): TagHost[] {
  const adding = pending.flatMap((edit) =>
    edit.kind === 'assign' && edit.assigned && normalizeTagName(edit.name) === tag.key
      ? [edit.host]
      : []
  )
  return [...new Set([...tag.hosts, ...adding])]
}

export type TagSearch<Tag> = {
  /** Tags whose name holds the search text. */
  matches: Tag[]
  /** The tag the text names exactly. */
  exact: Tag | undefined
  /** The trimmed text, when it is a valid name no tag has. */
  creatable: string | null
}

export function searchTags<Tag extends { key: string }>(
  tags: readonly Tag[],
  search: string
): TagSearch<Tag> {
  const needle = normalizeTagName(search)
  const exact = tags.find((tag) => tag.key === needle)
  return {
    matches: tags.filter((tag) => tag.key.includes(needle)),
    exact,
    creatable: exact === undefined && isValidTagName(search) ? search.trim() : null
  }
}
