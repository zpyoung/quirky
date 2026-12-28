// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import { getDefaultSettings } from '../../../shared/constants'
import { DEFAULT_AVATAR_SETTINGS } from '../../../shared/avatar/avatar-types'
import { useAppStore } from '@/store'
import { TOGGLE_FLOATING_TERMINAL_EVENT } from '@/lib/floating-terminal'
import * as contract from '../components/avatar/avatar-workspace'
import { openAvatarRules, openAvatarTab } from '../components/avatar/open-avatar-tab'
import { useFloatingWorkspacePanel } from './use-floating-workspace-panel'

const mocks = vi.hoisted(() => ({
  web: false,
  tools: 0,
  observation: { state: 'known', capabilities: ['avatar.v1'] },
  persistOpen: vi.fn(),
  setActiveView: vi.fn()
}))

vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  const useAppStore = create<{
    settings: GlobalSettings | null
    floatingWorkspacePanelOpen: boolean
    statusBarVisible: boolean
    setFloatingWorkspacePanelOpen: (open: boolean) => void
    setActiveView: typeof mocks.setActiveView
  }>((set) => ({
    settings: null,
    floatingWorkspacePanelOpen: false,
    statusBarVisible: true,
    setFloatingWorkspacePanelOpen: (open) => set({ floatingWorkspacePanelOpen: open }),
    setActiveView: mocks.setActiveView
  }))
  return { useAppStore }
})
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: vi.fn(async () => mocks.observation.capabilities),
  readLocalRuntimeCapabilityObservation: () => mocks.observation,
  subscribeLocalRuntimeCapabilityObservation: () => () => {}
}))
vi.mock('@/lib/floating-workspace-availability', () => ({
  floatingWorkspaceUnavailableReason: () => (mocks.web ? 'Desktop only' : null)
}))
vi.mock('../store/selectors', () => ({
  selectFloatingVisibleTabCount: () => mocks.tools
}))
vi.mock('../components/floating-terminal/floating-terminal-panel-view-state', () => ({
  persistFloatingTerminalPanelOpen: mocks.persistOpen
}))
vi.mock('@/lib/floating-workspace-tour-interaction-snapshot', () => ({
  createFloatingWorkspaceTourInteractionSnapshot: () => ({ recordFeatureInteractionForTour: false })
}))

function settings(avatar: boolean, tools: boolean): GlobalSettings {
  const defaults = getDefaultSettings('/tmp')
  return {
    ...defaults,
    avatar: { ...(defaults.avatar ?? DEFAULT_AVATAR_SETTINGS), enabled: avatar },
    floatingTerminalEnabled: tools
  }
}

beforeEach(() => {
  mocks.web = false
  mocks.tools = 0
  mocks.observation = { state: 'known', capabilities: ['avatar.v1'] }
  mocks.persistOpen.mockClear()
  mocks.setActiveView.mockClear()
  useAppStore.setState({
    settings: settings(true, true),
    floatingWorkspacePanelOpen: false,
    statusBarVisible: true
  })
})
afterEach(cleanup)

describe('Avatar workspace shell contract', () => {
  it('exports exactly the three shared functions', () => {
    expect(Object.keys(contract).sort()).toEqual([
      'requestAvatarWorkspaceFocus',
      'useAvatarWorkspaceEnabled',
      'useAvatarWorkspaceFocusRequest'
    ])
  })

  it.each([
    [true, true, true],
    [true, false, true],
    [false, true, true],
    [false, false, false]
  ])('keeps Avatar=%s and tools=%s independent', (avatar, tools, enabled) => {
    const saved = settings(avatar, tools)
    useAppStore.setState({ settings: saved, floatingWorkspacePanelOpen: true })
    mocks.tools = 2
    const view = renderHook(useFloatingWorkspacePanel)
    expect(view.result.current.enabled).toBe(enabled)
    expect(view.result.current.avatarEnabled).toBe(avatar)
    expect(view.result.current.toolsEnabled).toBe(tools)
    expect(view.result.current.shouldMountPanel).toBe(enabled)
    expect(view.result.current.showToggleButton).toBe(enabled)
    expect(view.result.current.open).toBe(enabled)
    expect(view.result.current.visibleTabCount).toBe(2)
    expect(useAppStore.getState().settings).toBe(saved)
  })

  it('keeps restored visibility while settings and the capability hydrate', () => {
    useAppStore.setState({ settings: null, floatingWorkspacePanelOpen: true })
    mocks.observation = { state: 'pending', capabilities: [] }
    const view = renderHook(useFloatingWorkspacePanel)
    expect(view.result.current.open).toBe(true)
    expect(view.result.current.shouldMountPanel).toBe(false)
    act(() => useAppStore.setState({ settings: settings(true, false) }))
    expect(view.result.current.open).toBe(true)
    mocks.observation = { state: 'known', capabilities: ['avatar.v1'] }
    view.rerender()
    expect(view.result.current.shouldMountPanel).toBe(true)
    expect(mocks.persistOpen).not.toHaveBeenCalled()
  })

  it('requires the local capability, not a healthy thread, and never enables tools', () => {
    useAppStore.setState({ settings: settings(true, false) })
    mocks.observation = { state: 'known', capabilities: [] }
    const view = renderHook(useFloatingWorkspacePanel)
    expect(view.result.current.enabled).toBe(false)
    mocks.observation = { state: 'known', capabilities: ['avatar.v1'] }
    view.rerender()
    expect(view.result.current.enabled).toBe(true)
    expect(view.result.current.toolsEnabled).toBe(false)
  })

  it('uses the configured launcher and falls back when the status bar is hidden', () => {
    useAppStore.setState({
      settings: { ...settings(true, false), floatingTerminalTriggerLocation: 'status-bar' }
    })
    const view = renderHook(useFloatingWorkspacePanel)
    expect(view.result.current.showToggleButton).toBe(false)
    act(() => useAppStore.setState({ statusBarVisible: false }))
    expect(view.result.current.showToggleButton).toBe(true)
  })

  it('delivers unmounted focus intent, and shortcut reopen never reissues it', () => {
    openAvatarTab()
    const view = renderHook(() => ({
      panel: useFloatingWorkspacePanel(),
      generation: contract.useAvatarWorkspaceFocusRequest()
    }))
    const generation = view.result.current.generation
    expect(generation).toBeGreaterThan(0)
    expect(view.result.current.panel.open).toBe(true)
    act(() => window.dispatchEvent(new Event(TOGGLE_FLOATING_TERMINAL_EVENT)))
    expect(view.result.current.panel.open).toBe(false)
    expect(view.result.current.panel.shouldMountPanel).toBe(true)
    act(() => window.dispatchEvent(new Event(TOGGLE_FLOATING_TERMINAL_EVENT)))
    expect(view.result.current.panel.open).toBe(true)
    expect(view.result.current.generation).toBe(generation)
    act(openAvatarTab)
    expect(view.result.current.panel.open).toBe(true)
    expect(view.result.current.generation).toBe(generation + 1)
    expect(mocks.persistOpen.mock.calls).toEqual([[false], [true]])
  })

  it('retains the mounted selection owner through disabling and re-enabling both features', () => {
    const view = renderHook(() => ({
      panel: useFloatingWorkspacePanel(),
      generation: contract.useAvatarWorkspaceFocusRequest()
    }))
    act(openAvatarTab)
    const generation = view.result.current.generation
    act(() => useAppStore.setState({ settings: settings(false, false) }))
    expect(view.result.current.panel.enabled).toBe(false)
    expect(view.result.current.panel.open).toBe(false)
    expect(view.result.current.panel.showToggleButton).toBe(false)
    expect(view.result.current.panel.shouldMountPanel).toBe(true)
    act(() => useAppStore.setState({ settings: settings(true, false) }))
    act(() => window.dispatchEvent(new Event(TOGGLE_FLOATING_TERMINAL_EVENT)))
    expect(view.result.current.panel.open).toBe(true)
    expect(view.result.current.generation).toBe(generation)
    expect(view.result.current.panel.shouldMountPanel).toBe(true)
  })

  it('persists explicit Avatar opening without touching settings, and leaves Rules unchanged', () => {
    useAppStore.setState({ settings: settings(true, false) })
    const saved = useAppStore.getState().settings
    const view = renderHook(useFloatingWorkspacePanel)
    act(openAvatarTab)
    expect(view.result.current.open).toBe(true)
    expect(mocks.persistOpen).toHaveBeenCalledWith(true)
    expect(useAppStore.getState().settings).toBe(saved)
    openAvatarRules()
    expect(mocks.setActiveView).toHaveBeenCalledWith('avatar-rules')
  })

  it('hides desktop routes on a web client even when both settings are restored on', () => {
    mocks.web = true
    const view = renderHook(useFloatingWorkspacePanel)
    act(openAvatarTab)
    expect(view.result.current.enabled).toBe(false)
    expect(view.result.current.open).toBe(false)
    expect(view.result.current.shouldMountPanel).toBe(false)
    expect(view.result.current.showToggleButton).toBe(false)
  })
})
