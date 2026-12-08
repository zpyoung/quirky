import { describe, expect, it } from 'vitest'
import { normalizeRightSidebarRoute } from './right-sidebar-route'

describe('normalizeRightSidebarRoute', () => {
  it('preserves the Issues route and resets its Explorer subview', () => {
    expect(normalizeRightSidebarRoute('issues', 'search')).toEqual({
      rightSidebarTab: 'issues',
      rightSidebarExplorerView: 'files'
    })
  })

  it('moves a persisted Ledger route to Issues', () => {
    expect(normalizeRightSidebarRoute('ledger', 'search')).toEqual({
      rightSidebarTab: 'issues',
      rightSidebarExplorerView: 'files'
    })
  })

  it('preserves the Needs you route', () => {
    expect(normalizeRightSidebarRoute('needs-you', 'search')).toEqual({
      rightSidebarTab: 'needs-you',
      rightSidebarExplorerView: 'files'
    })
  })

  it('moves a persisted Questions route to Needs you', () => {
    expect(normalizeRightSidebarRoute('ask')).toEqual({
      rightSidebarTab: 'needs-you',
      rightSidebarExplorerView: 'files'
    })
  })

  it('restores a serialized Issues route during hydration', () => {
    const persistedRoute = JSON.parse(
      JSON.stringify({ rightSidebarTab: 'issues', rightSidebarExplorerView: 'files' })
    )

    expect(
      normalizeRightSidebarRoute(
        persistedRoute.rightSidebarTab,
        persistedRoute.rightSidebarExplorerView,
        { installedPluginTabKeys: new Set() }
      )
    ).toEqual({ rightSidebarTab: 'issues', rightSidebarExplorerView: 'files' })
  })

  it('preserves the folder-only PR Checks route', () => {
    expect(normalizeRightSidebarRoute('pr-checks')).toEqual({
      rightSidebarTab: 'pr-checks',
      rightSidebarExplorerView: 'files'
    })
  })

  it('still normalizes invalid tabs to Explorer files', () => {
    expect(normalizeRightSidebarRoute('missing')).toEqual({
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files'
    })
  })

  it('preserves well-formed plugin panel tabs', () => {
    expect(normalizeRightSidebarRoute('plugin:quirky-samples.my-plugin/dashboard')).toEqual({
      rightSidebarTab: 'plugin:quirky-samples.my-plugin/dashboard',
      rightSidebarExplorerView: 'files'
    })
  })

  it('drops a well-formed tab once the installed plugin list proves it is stale', () => {
    expect(
      normalizeRightSidebarRoute('plugin:quirky-samples.removed/dashboard', undefined, {
        installedPluginTabKeys: new Set(['plugin:quirky-samples.present/dashboard'])
      })
    ).toEqual({
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files'
    })
  })

  it('normalizes malformed plugin tabs to Explorer files', () => {
    expect(normalizeRightSidebarRoute('plugin:quirky-samples.my-plugin')).toEqual({
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files'
    })
    expect(normalizeRightSidebarRoute('plugin:quirky-samples.my-plugin/panel/extra')).toEqual({
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files'
    })
    expect(normalizeRightSidebarRoute('plugin:My_Plugin/Panel!')).toEqual({
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files'
    })
  })
})
