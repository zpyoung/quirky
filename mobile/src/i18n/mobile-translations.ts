import type { SupportedUiLocale } from '../../../src/shared/ui-locale'
import catalog from './mobile-language-catalog.json'

type LocalizedUiLocale = Exclude<SupportedUiLocale, 'en'>
const translations: Readonly<Record<string, Record<LocalizedUiLocale, string> | undefined>> =
  catalog

export function getMobileTranslation(locale: LocalizedUiLocale, key: string): string | undefined {
  return translations[key]?.[locale]
}
