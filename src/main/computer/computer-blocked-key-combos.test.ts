import { describe, expect, it } from 'vitest'
import { assertComputerKeyComboAllowed } from './computer-blocked-key-combos'
import { validateComputerProviderActionParams } from './computer-provider-action-validation'

describe('computer blocked key combo security boundary', () => {
  it('blocks system shortcuts padded with control or Unicode whitespace characters', async () => {
    expect(() => assertComputerKeyComboAllowed({}, 'cmd+\u0085q', 'darwin')).toThrow(
      /would quit the app/
    )
    expect(() => assertComputerKeyComboAllowed({}, 'cmd+shift+​q', 'darwin')).toThrow(
      /would log out of macOS/
    )

    await expect(
      validateComputerProviderActionParams(
        'hotkey',
        { app: 'fixture', key: 'cmd+\u0085q' },
        'darwin'
      )
    ).rejects.toThrow(/Hotkey requires a modifier and one key/)
  })

  it('lets the caller opt in to a system shortcut', () => {
    expect(() =>
      assertComputerKeyComboAllowed({ allowSystemShortcut: true }, 'cmd+q', 'darwin')
    ).not.toThrow()
  })
})
