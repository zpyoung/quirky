import type { SupportedUiLocale } from '../../../src/shared/ui-locale'
import catalog from './mobile-dictation-catalog.json'

type DictationLocale = Exclude<SupportedUiLocale, 'en'>
const translations: Readonly<Record<string, Record<DictationLocale, string> | undefined>> = catalog

export function getDictationTranslation(locale: DictationLocale, key: string): string | undefined {
  return translations[key]?.[locale]
}
