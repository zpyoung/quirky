import { describe, expect, it } from 'vitest'
import {
  isPeerNameSyntax,
  normalizeSavedPeers,
  peerColorForKey,
  peerNameCollidesWithHarness,
  peerNameIsConsultSubcommand,
  resolvePeerRef,
  type SavedPeer
} from './consult-saved-peer'

const neon: SavedPeer = {
  id: 'p-neon',
  name: 'neon',
  agent: 'omp',
  model: 'neon-2',
  effort: 'high',
  color: 'peer-3'
}

describe('peer names', () => {
  it.each(['neon', 'n', 'gpt5_pro-2', 'a'.repeat(32)])('accepts %s', (name) => {
    expect(isPeerNameSyntax(name)).toBe(true)
  })

  it.each(['', 'Neon', '-neon', '_neon', 'ne on', 'neon/2', 'a'.repeat(33)])(
    'rejects %j',
    (name) => {
      expect(isPeerNameSyntax(name)).toBe(false)
    }
  )

  it('reserves harness ids', () => {
    expect(peerNameCollidesWithHarness('claude')).toBe(true)
    expect(peerNameCollidesWithHarness('codex')).toBe(true)
    expect(peerNameCollidesWithHarness('neon')).toBe(false)
  })

  it('reserves the consult subcommands', () => {
    expect(peerNameIsConsultSubcommand('wait')).toBe(true)
    expect(peerNameIsConsultSubcommand('open-point')).toBe(true)
    expect(peerNameIsConsultSubcommand('waiter')).toBe(false)
  })
})

describe('resolvePeerRef', () => {
  it('resolves a name against saved peers before the harness/model form', () => {
    expect(resolvePeerRef({ kind: 'name', name: 'neon' }, [neon])).toEqual({
      key: 'saved:p-neon',
      name: 'neon',
      agent: 'omp',
      model: 'neon-2',
      effort: 'high',
      color: 'peer-3',
      saved: true
    })
  })

  it('resolves an ad hoc name with a stable derived color', () => {
    const resolved = resolvePeerRef({ kind: 'name', name: 'codex/gpt-6' }, [neon])
    expect(resolved).toMatchObject({
      key: 'ad-hoc:codex/gpt-6',
      name: 'codex/gpt-6',
      agent: 'codex',
      model: 'gpt-6',
      effort: null,
      saved: false
    })
    expect(resolved?.color).toBe(peerColorForKey('ad-hoc:codex/gpt-6'))
  })

  it('pins the derived color so every build and platform agrees', () => {
    expect(peerColorForKey('ad-hoc:codex/gpt-6')).toBe('peer-8')
  })

  it('returns null for a name nothing matches', () => {
    expect(resolvePeerRef({ kind: 'name', name: 'sol' }, [neon])).toBeNull()
    expect(resolvePeerRef({ kind: 'saved', peerId: 'gone' }, [neon])).toBeNull()
  })
})

describe('normalizeSavedPeers', () => {
  it('drops invalid names, duplicate names and ineligible harnesses', () => {
    expect(
      normalizeSavedPeers([
        neon,
        { ...neon, id: 'p-dup' },
        { ...neon, id: 'p-bad', name: 'Bad Name' },
        { ...neon, id: 'p-pi', name: 'pi-peer', agent: 'pi' },
        { ...neon, id: 'p-nomodel', name: 'nomodel', model: '' },
        'not a peer'
      ])
    ).toEqual([neon])
  })

  it('keeps a peer whose name now equals a harness id', () => {
    const collided = { ...neon, id: 'p-claude', name: 'claude' }
    expect(normalizeSavedPeers([collided])).toEqual([collided])
  })

  it('clears an unknown color and a malformed effort instead of dropping the peer', () => {
    expect(normalizeSavedPeers([{ ...neon, color: 'peer-99', effort: 7 }])).toEqual([
      { ...neon, color: null, effort: null }
    ])
  })

  it('reads anything but an array as no peers', () => {
    expect(normalizeSavedPeers(undefined)).toEqual([])
    expect(normalizeSavedPeers({ neon })).toEqual([])
  })
})
