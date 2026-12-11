import type { SupportedUiLocale } from '../../../src/shared/ui-locale'
import { mobileDictationCatalog } from './mobile-dictation-catalog'
import { mobileDictationSetupCatalog } from './mobile-dictation-setup-catalog'

export function getDictationTranslation(
  locale: Exclude<SupportedUiLocale, 'en'>,
  key: string
): string | undefined {
  return mobileDictationCatalog[key]?.[locale] ?? mobileDictationSetupCatalog[key]?.[locale]
}
