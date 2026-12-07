import { describe, expect, it } from 'vitest'
import { rankSavedPeers } from './consult-peer-roster'

const peer = (name: string) => ({ name })

describe('rankSavedPeers', () => {
  it('ranks prefix matches, then substring matches, then the rest, without dropping any', () => {
    const names = rankSavedPeers([peer('neon'), peer('sol'), peer('ansi'), peer('zed')], 's').map(
      (p) => p.name
    )
    expect(names).toEqual(['sol', 'ansi', 'neon', 'zed'])
  })
})
