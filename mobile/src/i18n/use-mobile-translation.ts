import { useCallback, useSyncExternalStore } from 'react'
import type { SupportedUiLocale } from '../../../src/shared/ui-locale'
import {
  getMobileUiLocale,
  subscribeMobileUiLocale,
  translateForMobileLocale,
  type Translate
} from './mobile-i18n'

export function useMobileTranslation(): Translate {
  const locale = useMobileUiLocale()
  return useCallback<Translate>(
    (key, fallback, options) => translateForMobileLocale(locale, key, fallback, options),
    [locale]
  )
}

export function useMobileUiLocale(): SupportedUiLocale {
  return useSyncExternalStore(subscribeMobileUiLocale, getMobileUiLocale)
}
