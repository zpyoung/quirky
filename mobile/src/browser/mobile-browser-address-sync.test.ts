import { describe, expect, it } from 'vitest'

import { resolveMobileBrowserAddressSync } from './mobile-browser-address-sync'

const OLD = 'https://old.example/'
const NEW = 'https://new.example/'

describe('resolveMobileBrowserAddressSync', () => {
  it.each([
    ['syncs the tab URL when the input is not focused', false, OLD, false, true],
    ['defers tab URL sync while the user is editing', false, OLD, true, false],
    ['syncs the latest tab URL when editing ends', true, NEW, false, true],
    ['preserves typed text when focus and tab URL are unchanged', false, NEW, false, false]
  ])('%s', (_name, wasFocused, previousUrl, focused, shouldSyncValue) => {
    expect(
      resolveMobileBrowserAddressSync(
        { focused: wasFocused, url: previousUrl },
        { focused, url: NEW }
      )
    ).toEqual({ nextState: { focused, url: NEW }, shouldSyncValue })
  })
})
