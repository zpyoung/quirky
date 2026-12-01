const MAX_SLUG_LENGTH = 48
const FALLBACK_SLUG = 'workstream'

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function truncateAtDash(slug: string): string {
  if (slug.length <= MAX_SLUG_LENGTH) {
    return slug
  }
  const cut = slug.slice(0, MAX_SLUG_LENGTH)
  if (slug[MAX_SLUG_LENGTH] === '-') {
    return cut
  }
  const lastDash = cut.lastIndexOf('-')
  return (lastDash > 0 ? cut.slice(0, lastDash) : cut).replace(/-+$/, '')
}

/** Folder- and branch-safe slug from the name, prefixed by the tracker key unless the name already is. */
export function workstreamSlug(name: string, trackerKey?: string | null): string {
  const nameSlug = slugify(name)
  const keySlug = trackerKey ? slugify(trackerKey) : ''
  const hasKeyPrefix =
    keySlug !== '' && (nameSlug === keySlug || nameSlug.startsWith(`${keySlug}-`))
  const combined =
    keySlug && !hasKeyPrefix ? [keySlug, nameSlug].filter(Boolean).join('-') : nameSlug
  return truncateAtDash(combined) || FALLBACK_SLUG
}

/** `slug`, else `slug-2`, `slug-3`… for the first one not in `taken`. */
export function uniqueWorkstreamSlug(slug: string, taken: ReadonlySet<string>): string {
  if (!taken.has(slug)) {
    return slug
  }
  let suffix = 2
  while (taken.has(`${slug}-${suffix}`)) {
    suffix += 1
  }
  return `${slug}-${suffix}`
}

export function workstreamBranchBase(prefix: string | null, slug: string): string {
  return prefix ? `${prefix}/${slug}` : slug
}
