import { describe, expect, it } from 'vitest'
import { collectTerminalDockPaneKeysForTabTeardown } from './terminal-pane-dock-prune'

describe('collectTerminalDockPaneKeysForTabTeardown', () => {
  const paneLeafIds = [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222'
  ]

  it('collects every pane key for a genuinely closed tab', () => {
    expect(
      collectTerminalDockPaneKeysForTabTeardown({
        tabId: 'tab-1',
        tabStillExists: false,
        experimentalTerminalDockEnabled: true,
        paneLeafIds
      })
    ).toEqual([`tab-1:${paneLeafIds[0]}`, `tab-1:${paneLeafIds[1]}`])
  })

  it('returns nothing when the tab still exists elsewhere (rehome/remount)', () => {
    expect(
      collectTerminalDockPaneKeysForTabTeardown({
        tabId: 'tab-1',
        tabStillExists: true,
        experimentalTerminalDockEnabled: true,
        paneLeafIds
      })
    ).toEqual([])
  })

  it('returns nothing when the experimental dock flag is off', () => {
    expect(
      collectTerminalDockPaneKeysForTabTeardown({
        tabId: 'tab-1',
        tabStillExists: false,
        experimentalTerminalDockEnabled: false,
        paneLeafIds
      })
    ).toEqual([])
  })
})
