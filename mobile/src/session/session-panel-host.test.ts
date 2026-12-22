import { describe, it, expect } from 'vitest'
import {
  canDockSessionPanel,
  nextActivePanel,
  resolvePanelAction,
  panelRouteDescriptor,
  shouldShowSessionHeaderChecksAction,
  type ActivePanel
} from './session-panel-host'

const PANELS = ['sourceControl', 'files', 'pr'] as const

describe('nextActivePanel', () => {
  it('opens a panel from the closed state', () => {
    for (const panel of PANELS) {
      expect(nextActivePanel(null, panel)).toBe(panel)
    }
  })

  it('closes the panel when tapping the active one', () => {
    for (const panel of PANELS) {
      expect(nextActivePanel(panel, panel)).toBeNull()
    }
  })

  it('swaps to a different panel', () => {
    expect(nextActivePanel('sourceControl', 'files')).toBe('files')
    expect(nextActivePanel('files', 'pr')).toBe('pr')
    expect(nextActivePanel('pr', 'sourceControl')).toBe('sourceControl')
  })
})

describe('resolvePanelAction', () => {
  it.each([
    ['open', 'files', null, 'files'],
    ['close', 'pr', 'pr', null],
    ['swap', 'sourceControl', 'files', 'sourceControl']
  ] as const)('docks on wide layouts (%s)', (_name, tapped, current, next) => {
    expect(resolvePanelAction({ canDock: true, tapped, current })).toEqual({ kind: 'dock', next })
  })

  it('pushes the tapped panel when docking is unavailable regardless of current', () => {
    const currents: ActivePanel[] = [null, 'sourceControl', 'files', 'pr']
    for (const panel of PANELS) {
      for (const current of currents) {
        expect(resolvePanelAction({ canDock: false, tapped: panel, current })).toEqual({
          kind: 'push',
          panel
        })
      }
    }
  })
})

describe('canDockSessionPanel', () => {
  it('requires a wide layout and enough measured content-row width', () => {
    expect(canDockSessionPanel({ isWideLayout: true, availableWidth: 700, dockWidth: 340 })).toBe(
      true
    )
    expect(canDockSessionPanel({ isWideLayout: true, availableWidth: 699, dockWidth: 340 })).toBe(
      false
    )
    expect(canDockSessionPanel({ isWideLayout: false, availableWidth: 900, dockWidth: 340 })).toBe(
      false
    )
  })
})

describe('shouldShowSessionHeaderChecksAction', () => {
  it.each([
    [
      'shows Checks on git worktree routes once a checks-capable provider is confirmed',
      false,
      true,
      true,
      true
    ],
    // The pr-panel guard would no-op Checks for a provider without hosted checks.
    ['hides Checks for providers without hosted checks', false, true, false, false],
    ['hides Checks until the provider probe resolves', false, false, false, false],
    ['hides Checks on folder workspace session routes', true, true, true, false]
  ])('%s', (_name, isFolderWorkspaceRoute, repoContextLoaded, hostedChecksSupported, shown) => {
    expect(
      shouldShowSessionHeaderChecksAction({
        isFolderWorkspaceRoute,
        repoContextLoaded,
        hostedChecksSupported
      })
    ).toBe(shown)
  })
})

describe('panelRouteDescriptor', () => {
  it('maps each panel to its expo-router pathname', () => {
    expect(panelRouteDescriptor('sourceControl')).toEqual({
      pathname: '/h/[hostId]/source-control/[worktreeId]'
    })
    expect(panelRouteDescriptor('files')).toEqual({
      pathname: '/h/[hostId]/files/[worktreeId]'
    })
    expect(panelRouteDescriptor('pr')).toEqual({
      pathname: '/h/[hostId]/source-control/[worktreeId]',
      params: { tab: 'pr' }
    })
  })
})
