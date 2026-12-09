import { getMobileUiLocale, translate, type Translate } from './mobile-i18n'

export function useMobileTranslation(): Translate {
  return translate
}

export function useMobileUiLocale(): string {
  return getMobileUiLocale()
}
