import { describe, expect, it } from 'vitest'
import { resolveTerminalBrowserCommand } from './terminal-browser-command'

describe('resolveTerminalBrowserCommand', () => {
  it('falls back to the bare command without a launcher', () => {
    expect(resolveTerminalBrowserCommand(null)).toBe('quirky')
  })

  it('uses the absolute launcher when it is safe as a BROWSER value', () => {
    expect(
      resolveTerminalBrowserCommand('/Applications/Quirky.app/Contents/Resources/bin/quirky')
    ).toBe('/Applications/Quirky.app/Contents/Resources/bin/quirky')
  })

  it('names the launcher by basename when its path would be split or templated', () => {
    expect(resolveTerminalBrowserCommand('/Users/a b/Library/cli/bin/quirky')).toBe('quirky')
    expect(resolveTerminalBrowserCommand('/tmp/x:y/quirky')).toBe('quirky')
  })
})
