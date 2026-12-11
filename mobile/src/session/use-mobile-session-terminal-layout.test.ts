import { describe, expect, it } from 'vitest'
import { resolveTerminalPair } from './use-mobile-session-terminal-layout'

const terminals = [{ handle: 'first' }, { handle: 'second' }, { handle: 'third' }]

describe('mobile terminal split membership', () => {
  it('moves focus between visible terminals without moving either pane', () => {
    const original = ['first', 'second'] as const
    expect(resolveTerminalPair(terminals, 'second', original, 'first')).toBe(original)
  })

  it('puts a third selected terminal in the focused slot, keeping its peer in place', () => {
    const original = ['first', 'second'] as const
    expect(resolveTerminalPair(terminals, 'third', original, 'first')).toEqual(['third', 'second'])
    expect(resolveTerminalPair(terminals, 'third', original, 'second')).toEqual(['first', 'third'])
  })

  it('does not keep a departed companion or pair an unresolved selected handle', () => {
    const original = ['first', 'second'] as const
    expect(resolveTerminalPair([terminals[0], terminals[2]], 'first', original, 'first')).toEqual([
      'first',
      'third'
    ])
    expect(resolveTerminalPair(terminals, 'loading', original, 'first')).toBeNull()
  })
})
