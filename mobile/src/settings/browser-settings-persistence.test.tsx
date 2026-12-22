import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BrowserSettingsScreen from './browser-settings-screen'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { PickerModal } from '../components/PickerModal'
import {
  loadTerminalLinkOpenMode,
  saveTerminalLinkOpenMode,
  type MobileTerminalLinkOpenMode
} from '../storage/preferences'

vi.mock('expo-router', () => ({ useRouter: () => ({ back() {} }) }))
vi.mock('../components/PickerModal', () => ({ PickerModal: () => null }))
vi.mock('../storage/preferences', () => ({
  loadTerminalLinkOpenMode: vi.fn(),
  saveTerminalLinkOpenMode: vi.fn()
}))
afterEach(() => {
  vi.resetAllMocks()
})

function holdLoad() {
  const load = deferredPromise<MobileTerminalLinkOpenMode>()
  vi.mocked(loadTerminalLinkOpenMode).mockReturnValue(load.promise)
  return (mode: MobileTerminalLinkOpenMode) => act(async () => load.resolve(mode))
}

async function mountAndSelect(mode: MobileTerminalLinkOpenMode) {
  const renderer = await mountTreeAsync(createElement(BrowserSettingsScreen))
  await act(async () => {
    renderer.root.findByType(PickerModal).props.onSelect(mode)
  })
  return {
    selected: () => renderer.root.findByType(PickerModal).props.selected,
    text: () => JSON.stringify(renderer.toJSON())
  }
}

const failSaves = () =>
  vi.mocked(saveTerminalLinkOpenMode).mockRejectedValue(new Error('storage unavailable'))

describe('browser settings persistence', () => {
  it('does not replace a new selection with an older pending hydration read', async () => {
    const finishLoad = holdLoad()
    vi.mocked(saveTerminalLinkOpenMode).mockResolvedValue()
    const screen = await mountAndSelect('phone-browser')
    await finishLoad('quirky-browser')
    expect(screen.selected()).toBe('phone-browser')
    expect(screen.text()).toContain('Phone browser')
  })

  it('restores the saved destination when changing the destination fails', async () => {
    vi.mocked(loadTerminalLinkOpenMode).mockResolvedValue('quirky-browser')
    failSaves()
    const screen = await mountAndSelect('phone-browser')
    expect(screen.selected()).toBe('quirky-browser')
    expect(screen.text()).toContain('Could not save browser preferences')
  })

  it('restores the hydrated destination when the save fails before the first read finishes', async () => {
    const finishLoad = holdLoad()
    failSaves()
    const screen = await mountAndSelect('quirky-browser')
    await finishLoad('phone-browser')
    expect(screen.selected()).toBe('phone-browser')
    expect(screen.text()).toContain('Could not save browser preferences')
  })
})
