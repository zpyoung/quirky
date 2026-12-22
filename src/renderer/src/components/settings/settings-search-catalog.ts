import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword, uniqueKeywords } from './settings-search-keywords'
import type { SettingsSearchEntry } from './settings-search'

export type LocalizedSearchEntry = SettingsSearchEntry &
  Required<Pick<SettingsSearchEntry, 'title' | 'description' | 'keywords'>>

type LocalizedText = readonly [key: string, fallback: string]

type CatalogEntrySpec = Omit<SettingsSearchEntry, 'title' | 'description' | 'keywords'> & {
  title: LocalizedText | string
  description?: LocalizedText | string
  /** Localization key to English fallback, or the fallback followed by English-only aliases. */
  keywords?: Record<string, string | readonly [fallback: string, ...aliases: string[]]>
  /** Terms indexed verbatim in every language, such as brands or another entry's keywords. */
  extraKeywords?: readonly string[]
}

type CatalogItem = CatalogEntrySpec | (() => SettingsSearchEntry | readonly SettingsSearchEntry[])

function resolveKey(prefix: string, key: string): string {
  return key.includes('.') ? key : prefix + key
}

function resolveText(prefix: string, text: LocalizedText | string): string {
  return typeof text === 'string' ? text : translate(resolveKey(prefix, text[0]), text[1])
}

/**
 * Resolves one search entry in the current language. A key without a dot is relative to `prefix`;
 * a dotted key is absolute. `verify-localization-catalog.mjs` reads these literals, so keep the
 * prefix, keys and fallbacks as inline string literals.
 */
export function catalogEntry(prefix: string, spec: CatalogEntrySpec): LocalizedSearchEntry {
  const { title, description = '', keywords, extraKeywords, ...rest } = spec
  return {
    ...rest,
    title: resolveText(prefix, title),
    description: resolveText(prefix, description),
    keywords: uniqueKeywords([
      ...Object.entries(keywords ?? {}).flatMap(([key, value]) => {
        const [fallback, ...aliases] = typeof value === 'string' ? [value] : value
        return translateSearchKeyword(resolveKey(prefix, key), fallback, { aliases })
      }),
      ...(extraKeywords ?? [])
    ])
  }
}

/** A lazily localized list of search entries; function items compose other catalogs. */
export function catalog(
  prefix: string,
  items: readonly CatalogItem[]
): () => SettingsSearchEntry[] {
  return createLocalizedCatalog(() =>
    items.flatMap((item) => (typeof item === 'function' ? item() : catalogEntry(prefix, item)))
  )
}
