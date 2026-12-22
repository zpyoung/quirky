import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AsyncStorage from '@react-native-async-storage/async-storage'
import TerminalSettingsScreen from '../../app/terminal-settings'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { PickerModal } from '../components/PickerModal'

const storage = vi.hoisted(
  (): {
    values: Map<string, string>
    firstTextRead?: Promise<string | null>
  } => ({ values: new Map() })
)

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => {
      if (key === 'quirky:terminalTextScale' && storage.firstTextRead) {
        const pending = storage.firstTextRead
        storage.firstTextRead = undefined
        return pending
      }
      return storage.values.get(key) ?? null
    }),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.values.set(key, value)
    })
  }
}))
vi.mock('react-native-gesture-handler', () => ({ GestureHandlerRootView: 'View' }))
vi.mock('react-native-reanimated', () => ({
  default: { ScrollView: 'ScrollView' },
  useAnimatedRef: () => ({ current: null }),
  useSharedValue: (value: number) => ({ value }),
  useAnimatedScrollHandler: () => () => {}
}))
vi.mock('expo-router', () => ({ useRouter: () => ({ back() {} }) }))
vi.mock('../components/PickerModal', () => ({ PickerModal: () => null }))
vi.mock('../components/TerminalShortcutSettings', () => ({ TerminalShortcutSettings: () => null }))
vi.mock('../transport/host-store', () => ({ loadHosts: async () => [] }))
vi.mock('../transport/settings-host-client-connections', () => ({
  useFocusedSettingsHostClients: () => ({ clients: [], focused: true })
}))
vi.mock('../terminal/terminal-settings-scroll-lock', () => ({
  setTerminalSettingsScrollEnabled() {}
}))

afterEach(() => {
  storage.firstTextRead = undefined
  storage.values.clear()
  vi.clearAllMocks()
})

async function mountSettings() {
  const renderer = await mountTreeAsync(createElement(TerminalSettingsScreen))
  return () =>
    renderer.root
      .findAllByType(PickerModal)
      .find((node) => node.props.title === 'Terminal text size')!
}

describe('terminal settings text-size hydration', () => {
  it('keeps a saved user selection when the older storage read finishes', async () => {
    const initialRead = deferredPromise<string>()
    storage.firstTextRead = initialRead.promise
    const picker = await mountSettings()
    expect(picker().props.selected).toBe('13')

    await act(async () => {
      picker().props.onSelect('20')
    })
    expect(picker().props.selected).toBe('20')
    expect(AsyncStorage.setItem).toHaveBeenCalledWith('quirky:terminalTextScale', String(20 / 13))
    expect(storage.values.get('quirky:terminalTextScale')).toBe(String(20 / 13))

    await act(async () => {
      initialRead.resolve('0.75')
    })
    expect(picker().props.selected).toBe('20')
  })

  it('still hydrates the saved size when the user has not edited it', async () => {
    storage.values.set('quirky:terminalTextScale', '0.75')
    const picker = await mountSettings()
    expect(picker().props.selected).toBe('10')
  })
})
