import { expect, it, vi } from 'vitest'
import { getMobileUiLocale, translate } from './mobile-i18n'
import {
  setMobileLanguagePreference,
  startMobileLanguagePreference
} from './mobile-language-preference'

const { readPreference, persist } = vi.hoisted(() => ({
  readPreference: Promise.withResolvers<string | null>(),
  persist: vi.fn(async () => {})
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: () => readPreference.promise, setItem: persist }
}))
vi.mock('react-native', () => ({ AppState: { addEventListener: vi.fn() } }))
vi.mock('./system-ui-locale', () => ({ readDeviceUiLocaleTags: () => ['fr-CA'] }))

it('uses the system language until a local choice wins over a pending saved preference', async () => {
  const loading = startMobileLanguagePreference()
  expect(getMobileUiLocale()).toBe('fr')
  expect(translate('common.back', 'Back')).toBe('Retour')

  await setMobileLanguagePreference('es')
  readPreference.resolve('ko')
  await loading

  expect(translate('common.back', 'Back')).toBe('Atrás')
  expect(translate('untranslated', 'Copy {{file}}', { file: 'README.md' })).toBe('Copy README.md')
  expect(persist).toHaveBeenCalledWith('quirky:display-language', 'es')
})
