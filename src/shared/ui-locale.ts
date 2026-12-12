import {
  UI_LANGUAGE_ENGLISH,
  UI_LANGUAGE_CHINESE,
  UI_LANGUAGE_SYSTEM,
  normalizeUiLanguage,
  type UiLanguage
} from './ui-language'

export const SUPPORTED_UI_LOCALES = ['en', 'zh', 'ko', 'ja', 'es', 'fr'] as const
export type SupportedUiLocale = (typeof SUPPORTED_UI_LOCALES)[number]
export const DEFAULT_UI_LOCALE: SupportedUiLocale = UI_LANGUAGE_ENGLISH

export function normalizeSupportedUiLocale(locale: string | undefined): SupportedUiLocale {
  const tag = (locale ?? DEFAULT_UI_LOCALE).trim().toLowerCase().replace(/_/g, '-')
  const primary = tag.split('-', 1)[0] as SupportedUiLocale
  if (primary === UI_LANGUAGE_CHINESE) {
    return /^zh-(?:tw|hk|hant)/.test(tag) ? DEFAULT_UI_LOCALE : primary
  }
  return SUPPORTED_UI_LOCALES.includes(primary) ? primary : DEFAULT_UI_LOCALE
}

export function resolveUiLocale(
  language: UiLanguage,
  systemLocale: string | undefined = DEFAULT_UI_LOCALE
): string {
  const setting = normalizeUiLanguage(language)
  return setting === UI_LANGUAGE_SYSTEM ? normalizeSupportedUiLocale(systemLocale) : setting
}

export function getRendererSystemLocale(): string {
  return typeof navigator === 'undefined' || !navigator.language
    ? DEFAULT_UI_LOCALE
    : navigator.language
}

export function resolveRendererUiLocale(language: UiLanguage): string {
  const systemLocale = language === UI_LANGUAGE_SYSTEM ? getRendererSystemLocale() : undefined
  return resolveUiLocale(language, systemLocale)
}
