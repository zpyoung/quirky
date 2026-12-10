import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import {
  isPluginUiLanguage,
  normalizeUiLanguage,
  type BuiltInUiLanguage
} from '../../../src/shared/ui-language'
import { normalizeSupportedUiLocale } from '../../../src/shared/ui-locale'
import { setMobileUiLocale } from './mobile-i18n'
import { readDeviceUiLocaleTags } from './system-ui-locale'

const STORAGE_KEY = 'quirky:display-language'
const observers = new Set<() => void>()
let preference: BuiltInUiLanguage = 'system'
let chosen = false
let started: Promise<void> | null = null

function apply(): void {
  const locale = preference === 'system' ? readDeviceUiLocaleTags()[0] : preference
  setMobileUiLocale(normalizeSupportedUiLocale(locale))
  for (const observer of observers) {
    observer()
  }
}

export function startMobileLanguagePreference(): Promise<void> {
  if (started === null) {
    apply()
    AppState.addEventListener('change', (state) => {
      if (state === 'active' && preference === 'system') {
        apply()
      }
    })
    started = AsyncStorage.getItem(STORAGE_KEY)
      .then((saved) => {
        if (!chosen) {
          const normalized = normalizeUiLanguage(saved)
          preference = isPluginUiLanguage(normalized) ? 'system' : normalized
          apply()
        }
      })
      .catch(() => {})
  }
  return started
}

export function setMobileLanguagePreference(value: BuiltInUiLanguage): Promise<void> {
  chosen = true
  preference = value
  apply()
  return AsyncStorage.setItem(STORAGE_KEY, value)
}

function subscribe(listener: () => void): () => void {
  observers.add(listener)
  return () => observers.delete(listener)
}

export function useMobileLanguagePreference(): BuiltInUiLanguage {
  return useSyncExternalStore(subscribe, () => preference)
}
