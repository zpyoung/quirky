import { describe, expect, it } from 'vitest'
import { parsePills, pillText, rememberAgentPillHandles } from './pills'

describe('file pill serialisation', () => {
  it.each(['src/a b/c d.ts', '"quoted".ts', 'dir/say "hi" now.ts', 'back\\slash dir/x.ts'])(
    'round-trips %s',
    (path) => {
      const text = `see ${pillText({ kind: 'file', path })}`
      expect(parsePills(text).map((p) => p.pill)).toEqual([{ kind: 'file', path }])
    }
  )

  it('keeps a path without whitespace unquoted', () => {
    expect(pillText({ kind: 'file', path: 'src/a.ts' })).toBe('@src/a.ts ')
  })
})

describe('skill pills', () => {
  const catalog = new Map([['quirk:brainstorming', '/skills/brainstorming/SKILL.md']])

  it('serialises as the slash name, like a command', () => {
    expect(pillText({ kind: 'skill', name: 'pdf', path: '/skills/pdf/SKILL.md' })).toBe('/pdf ')
  })

  it('restores a slash name the catalog lists as a skill pill carrying its path', () => {
    expect(parsePills('/quirk:brainstorming add CSV export', catalog)).toEqual([
      {
        from: 0,
        to: '/quirk:brainstorming '.length,
        pill: {
          kind: 'skill',
          name: 'quirk:brainstorming',
          path: '/skills/brainstorming/SKILL.md'
        }
      }
    ])
  })

  it('keeps a slash name the catalog does not list as a command pill', () => {
    expect(parsePills('/compact now', catalog).map((p) => p.pill)).toEqual([
      { kind: 'command', name: 'compact' }
    ])
  })

  it('reads every slash name as a command pill without a catalog', () => {
    expect(parsePills('/quirk:brainstorming idea').map((p) => p.pill)).toEqual([
      { kind: 'command', name: 'quirk:brainstorming' }
    ])
  })
})

describe('agent pills', () => {
  it('reads @@handle text back as an agent pill once the handle is listed, and as a peer before', () => {
    const text = `${pillText({ kind: 'agent', handle: 'reef' })}check the tests`
    expect(text).toBe('@@reef check the tests')
    expect(parsePills(text).map((p) => p.pill)).toEqual([{ kind: 'peer', token: 'reef' }])

    rememberAgentPillHandles(['reef'])

    expect(parsePills(text).map((p) => p.pill)).toEqual([{ kind: 'agent', handle: 'reef' }])
    expect(parsePills('@reef ').map((p) => p.pill)).toEqual([{ kind: 'file', path: 'reef' }])
  })
})

describe('peer pills', () => {
  it('reads @@name and @@harness/model as peers, not as a file named @name', () => {
    expect(parsePills('ask @@neon ').map((p) => p.pill)).toEqual([{ kind: 'peer', token: 'neon' }])
    expect(parsePills('@@codex/gpt-5.1 ').map((p) => p.pill)).toEqual([
      { kind: 'peer', token: 'codex/gpt-5.1' }
    ])
  })

  it('round-trips through its text form', () => {
    expect(pillText({ kind: 'peer', token: 'neon' })).toBe('@@neon ')
  })

  it('still reads a single @ as a file', () => {
    expect(parsePills('@src/a.ts ').map((p) => p.pill)).toEqual([
      { kind: 'file', path: 'src/a.ts' }
    ])
  })
})
