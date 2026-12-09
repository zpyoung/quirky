import { describe, expect, it } from 'vitest'
import { checkTidyUp } from './bot-tidy-up'

const NOW = new Date(2026, 11, 9, 3, 30).getTime()

function memory(lines: string[]): string {
  return ['# Memory', '', ...lines, ''].join('\n')
}

function reply(memoryLines: string[], extra: string[] = []): string {
  return [
    'BEGIN MEMORY.md',
    ...memory(memoryLines).trimEnd().split('\n'),
    'END MEMORY.md',
    ...extra
  ].join('\n')
}

const DATED = Array.from(
  { length: 10 },
  (_, index) => `- 2026-11-${String(index + 10).padStart(2, '0')} fact ${index}`
)

describe('checkTidyUp', () => {
  it('accepts a merge and files a copied line into a topic, archiving what left', () => {
    const before = memory([...DATED, 'Always squash merge'])
    const result = checkTidyUp(
      before,
      reply(
        [...DATED.slice(1), 'Always squash merge'],
        ['BEGIN memory/release.md', '# Release', DATED[1], 'END memory/release.md']
      ),
      NOW
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.plan.topics).toEqual({ release: [DATED[1]] })
      expect(result.plan.archive).toEqual([`${DATED[0]} · moved 2026-12-09`])
    }
  })

  it('refuses a reply that drops an undated line, so pinned facts survive', () => {
    const before = memory([...DATED, 'Always squash merge'])
    expect(checkTidyUp(before, reply(DATED), NOW)).toEqual({ ok: false, failure: 'dropped-pinned' })
  })

  it('refuses filing a line memory never held, so a tidy-up cannot add facts that way', () => {
    const before = memory(DATED)
    const result = checkTidyUp(
      before,
      reply(DATED, ['BEGIN memory/notes.md', '- 2026-12-01 a new claim', 'END memory/notes.md']),
      NOW
    )
    expect(result).toEqual({ ok: false, failure: 'not-copied' })
  })

  it('refuses dropping more than a fifth of the lines', () => {
    const before = memory(DATED)
    expect(checkTidyUp(before, reply(DATED.slice(3)), NOW)).toEqual({
      ok: false,
      failure: 'too-many-removed'
    })
  })

  it('refuses adding many new lines and the archive topic name', () => {
    const before = memory(DATED)
    const added = Array.from({ length: 7 }, (_, index) => `- 2026-12-09 learned ${index}`)
    expect(checkTidyUp(before, reply([...DATED, ...added]), NOW)).toEqual({
      ok: false,
      failure: 'too-many-added'
    })
    expect(
      checkTidyUp(
        before,
        reply(DATED, ['BEGIN memory/archive.md', DATED[0], 'END memory/archive.md']),
        NOW
      )
    ).toEqual({ ok: false, failure: 'bad-topic' })
  })

  it('drops a new secret-looking line instead of writing it', () => {
    const before = memory(DATED)
    const result = checkTidyUp(
      before,
      reply([...DATED, '- 2026-12-09 token: ghp_abcdefghijklmnopqrstuvwx']),
      NOW
    )
    expect(result.ok && result.plan.memory.includes('ghp_')).toBe(false)
  })

  it('refuses a reply with no MEMORY.md block', () => {
    expect(checkTidyUp(memory(DATED), 'nothing to change', NOW)).toEqual({
      ok: false,
      failure: 'no-draft'
    })
  })

  it('counts lines added alongside a filing against the six-fact limit', () => {
    const filing = checkTidyUp(
      memory([...DATED, ...DATED.map((line) => line.replace('fact', 'note'))]),
      reply(
        [
          ...DATED.slice(2),
          ...DATED.map((line) => line.replace('fact', 'note')),
          ...Array.from({ length: 7 }, (_, index) => `- 2026-12-09 claim ${index}`)
        ],
        ['BEGIN memory/old.md', DATED[0], DATED[1], 'END memory/old.md']
      ),
      NOW
    )
    expect(filing).toEqual({ ok: false, failure: 'too-many-added' })
  })
})
