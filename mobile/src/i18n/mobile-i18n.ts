import type { SupportedUiLocale } from '../../../src/shared/ui-locale'
import { mobileLanguageCatalog } from './mobile-language-catalog'
import { mobileDictationCatalog } from './mobile-dictation-catalog'
import { mobileDictationSetupCatalog } from './mobile-dictation-setup-catalog'

export type Translate = (key: string, fallback: string, options?: Record<string, unknown>) => string

const resources: Partial<Record<SupportedUiLocale, Readonly<Record<string, string>>>> =
  mobileLanguageCatalog
const subscribers = new Set<() => void>()
let mobileLocale: SupportedUiLocale = 'en'

export function translateForMobileLocale(
  locale: SupportedUiLocale,
  key: string,
  fallback: string,
  options?: Record<string, unknown>
): string {
  const text =
    resources[locale]?.[key] ??
    (locale === 'en'
      ? undefined
      : (mobileDictationCatalog[key]?.[locale] ?? mobileDictationSetupCatalog[key]?.[locale])) ??
    fallback
  if (!options) {
    return text
  }
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => {
    const value = options[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : match
  })
}

export function getMobileUiLocale(): SupportedUiLocale {
  return mobileLocale
}

export function setMobileUiLocale(locale: SupportedUiLocale): void {
  if (mobileLocale === locale) {
    return
  }
  mobileLocale = locale
  for (const listener of subscribers) {
    listener()
  }
}

export function subscribeMobileUiLocale(listener: () => void): () => void {
  subscribers.add(listener)
  return () => subscribers.delete(listener)
}

export const translate: Translate = (key, fallback, options) =>
  translateForMobileLocale(mobileLocale, key, fallback, options)
