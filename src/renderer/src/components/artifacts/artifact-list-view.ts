import type { LocalArtifact } from '../../../../shared/local-artifacts'

export type ArtifactListFilter = {
  types: readonly string[]
  updated: 'any' | 'today' | 'week' | 'month'
  expires: 'any' | 'week' | 'expired' | 'never'
}

export const EMPTY_ARTIFACT_FILTER: ArtifactListFilter = {
  types: [],
  updated: 'any',
  expires: 'any'
}

export type ArtifactSortField = 'name' | 'type' | 'size' | 'updatedAt' | 'expiresAt'
export type ArtifactSort = { field: ArtifactSortField; direction: 'ascending' | 'descending' }
export const DEFAULT_ARTIFACT_SORT: ArtifactSort = { field: 'updatedAt', direction: 'descending' }

const DAY_MS = 86_400_000

export function countArtifactFilters(filter: ArtifactListFilter): number {
  return (
    Number(filter.types.length > 0) +
    Number(filter.updated !== 'any') +
    Number(filter.expires !== 'any')
  )
}

export function nextArtifactSort(sort: ArtifactSort, field: ArtifactSortField): ArtifactSort {
  if (sort.field !== field) {
    return { field, direction: 'ascending' }
  }
  if (sort.direction === 'ascending') {
    return { field, direction: 'descending' }
  }
  return field === DEFAULT_ARTIFACT_SORT.field
    ? { field, direction: 'ascending' }
    : DEFAULT_ARTIFACT_SORT
}

export function sortArtifacts(
  artifacts: readonly LocalArtifact[],
  sort: ArtifactSort,
  locale: string
): readonly LocalArtifact[] {
  if (artifacts.length < 2) {
    return artifacts
  }
  const { field, direction } = sort
  const sign = direction === 'ascending' ? 1 : -1
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true })
  return artifacts.toSorted((left, right) => {
    const a = left[field]
    const b = right[field]
    if (a === null) {
      return b === null ? 0 : 1
    }
    if (b === null) {
      return -1
    }
    return (
      sign *
      (typeof a === 'number' && typeof b === 'number'
        ? a - b
        : collator.compare(String(a), String(b)))
    )
  })
}

export function filterArtifacts(
  artifacts: readonly LocalArtifact[],
  filter: ArtifactListFilter,
  query: string,
  now: number,
  locale: string
): readonly LocalArtifact[] {
  const search = query.trim().toLocaleLowerCase(locale)
  if (!search && countArtifactFilters(filter) === 0) {
    return artifacts
  }
  const types = new Set(filter.types)
  const updatedSince =
    filter.updated === 'today'
      ? new Date(now).setHours(0, 0, 0, 0)
      : filter.updated === 'week'
        ? now - 7 * DAY_MS
        : filter.updated === 'month'
          ? now - 30 * DAY_MS
          : -Infinity
  return artifacts.filter(({ name, type, updatedAt, expiresAt }) => {
    if (types.size > 0 && !types.has(type)) {
      return false
    }
    if (
      updatedAt < updatedSince ||
      (search &&
        !name.toLocaleLowerCase(locale).includes(search) &&
        !type.toLocaleLowerCase(locale).includes(search))
    ) {
      return false
    }
    switch (filter.expires) {
      case 'expired':
        return expiresAt !== null && expiresAt <= now
      case 'week':
        return expiresAt !== null && expiresAt > now && expiresAt <= now + 7 * DAY_MS
      case 'never':
        return expiresAt === null
      case 'any':
        return true
    }
  })
}

export function artifactSelectionKey({ entry, revision }: LocalArtifact): string {
  return `${entry}\0${revision}`
}

export function toggleArtifactRange(
  checked: ReadonlySet<string>,
  visible: readonly string[],
  anchor: string | null,
  target: string
): Set<string> {
  const next = new Set(checked)
  const targetIndex = visible.indexOf(target)
  const anchorIndex = anchor === null ? -1 : visible.indexOf(anchor)
  const range =
    anchorIndex === -1 || targetIndex === -1
      ? [target]
      : visible.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1)
  const select = !checked.has(target)
  for (const key of range) {
    if (select) {
      next.add(key)
    } else {
      next.delete(key)
    }
  }
  return next
}
