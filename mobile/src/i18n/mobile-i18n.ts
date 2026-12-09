export type Translate = (key: string, fallback: string, options?: Record<string, unknown>) => string

/** Quirky Mobile ships English only; the key is kept so a catalog can resolve it later. */
export function translate(
  _key: string,
  fallback: string,
  options?: Record<string, unknown>
): string {
  if (!options) {
    return fallback
  }
  return fallback.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => {
    const value = options[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : match
  })
}

export function getMobileUiLocale(): string {
  return 'en'
}
