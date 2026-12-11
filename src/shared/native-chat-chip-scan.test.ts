import { describe, expect, it } from 'vitest'
import {
  distinctNativeChatChipTargets,
  nativeChatChipKey,
  parseNativeChatChipKey,
  scanNativeChatChips,
  type NativeChatChipTarget
} from './native-chat-chip-scan'

function targets(text: string) {
  return scanNativeChatChips(text).map((span) => span.target)
}

function texts(text: string) {
  return scanNativeChatChips(text).map((span) => span.text)
}

describe('scanNativeChatChips in prose', () => {
  it('finds the four kinds the chip rules name, in order, with their original text', () => {
    const text = 'Fixed QRK-38 in PR #770, commit 411a6511d1 touched src/a/logic.ts:12:4.'
    const spans = scanNativeChatChips(text)
    expect(spans.map((span) => span.target)).toEqual([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' },
      { kind: 'path', path: 'src/a/logic.ts', line: 12, column: 4 }
    ])
    for (const span of spans) {
      expect(text.slice(span.start, span.end)).toBe(span.text)
    }
    expect(spans.map((span) => span.text)).toEqual([
      'QRK-38',
      'PR #770',
      '411a6511d1',
      'src/a/logic.ts:12:4'
    ])
  })

  it('needs an explicit PR prefix, so a bare #770 stays prose', () => {
    expect(targets('see #770 and issue #12')).toEqual([])
    expect(targets('PR#5, pr #6 and pull request #7')).toEqual([
      { kind: 'pr', number: 5 },
      { kind: 'pr', number: 6 },
      { kind: 'pr', number: 7 }
    ])
    expect(targets('PRs #8 and PR #9x')).toEqual([])
  })

  it('takes 7 to 40 lowercase hex with a digit and a letter as a commit', () => {
    expect(texts('a1b2c3d then 0123456789abcdef0123456789abcdef01234567')).toEqual([
      'a1b2c3d',
      '0123456789abcdef0123456789abcdef01234567'
    ])
    expect(targets('a1b2c3 is too short')).toEqual([])
    expect(targets(`${'a1'.repeat(32)} is a sha256, not a commit`)).toEqual([])
  })

  it('leaves numbers, hex words, colors, digests and uuids alone', () => {
    expect(
      targets(
        [
          'call 1234567 or read deadbeef',
          'color #a1b2c3d4',
          'image sha256:a1b2c3d4e5f6',
          'id 123e4567-e89b-12d3-a456-426614174000',
          'pkg@1a2b3c4d',
          'DEADBEEF1'
        ].join(' ')
      )
    ).toEqual([])
  })

  it('ends a mention at sentence punctuation but not inside a longer token', () => {
    expect(texts('Done in a1b2c3d. Then QRK-4, QRK-5; and QRK-6.')).toEqual([
      'a1b2c3d',
      'QRK-4',
      'QRK-5',
      'QRK-6'
    ])
    expect(targets('a1b2c3d.ts and QRK-7.md and xQRK-8 and QRK-9-old and qrk-10')).toEqual([])
  })

  it('accepts issue keys in the display form only', () => {
    expect(targets('QRK-38 AB-1 A1B2C3-4')).toEqual([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'issue', key: 'AB-1' },
      { kind: 'issue', key: 'A1B2C3-4' }
    ])
    expect(targets('A-1 ABCDEFG-1 QRK-0 QRK-D12')).toEqual([])
  })

  it('keeps line and column suffixes on paths, including absolute and home paths', () => {
    expect(targets('src/a.ts ./b/c.md:3 ../d/e.json:1:2 /Users/x/f.ts ~/g/h.yml')).toEqual([
      { kind: 'path', path: 'src/a.ts' },
      { kind: 'path', path: './b/c.md', line: 3 },
      { kind: 'path', path: '../d/e.json', line: 1, column: 2 },
      { kind: 'path', path: '/Users/x/f.ts' },
      { kind: 'path', path: '~/g/h.yml' }
    ])
  })

  it('reads the separator the host wrote, so Windows drive, UNC and backslash paths are paths', () => {
    expect(
      targets(
        String.raw`C:\repo\src\a.ts, C:/repo/a.ts:12, src\app\Main.tsx:3:4 and \\srv\share\b.md.`
      )
    ).toEqual([
      { kind: 'path', path: String.raw`C:\repo\src\a.ts` },
      { kind: 'path', path: 'C:/repo/a.ts', line: 12 },
      { kind: 'path', path: String.raw`src\app\Main.tsx`, line: 3, column: 4 },
      { kind: 'path', path: String.raw`\\srv\share\b.md` }
    ])
    expect(texts(String.raw`QRK-3 in C:\repo\QRK-3\a.ts`)).toEqual([
      'QRK-3',
      String.raw`C:\repo\QRK-3\a.ts`
    ])
  })

  it('takes a file directly under a root and scoped package segments', () => {
    expect(
      texts(String.raw`/root.ts ./a.md C:\b.json @types/react/index.d.ts x/@s/p/c.ts`)
    ).toEqual([
      '/root.ts',
      './a.md',
      String.raw`C:\b.json`,
      '@types/react/index.d.ts',
      'x/@s/p/c.ts'
    ])
  })

  it('keeps a + inside a segment, but never starts a path with one', () => {
    expect(texts('see src/c++/foo.h and lib/g++-12/x.cc:4 or +src/a.ts')).toEqual([
      'src/c++/foo.h',
      'lib/g++-12/x.cc:4',
      'src/a.ts'
    ])
  })

  it('needs a separator for a path in prose, so a bare filename stays prose', () => {
    expect(targets('see logic.md and a.ts')).toEqual([])
  })

  it('skips anything inside a URL or an email address', () => {
    expect(
      targets(
        [
          'https://github.com/o/r/pull/770/files/src/a.ts',
          'http://x.io/QRK-38/a1b2c3d',
          'www.example.com/docs/a.html',
          'mailto:dev@x.io',
          'git@github.com:o/r.git',
          'QRK-1@corp.example.com'
        ].join(' ')
      )
    ).toEqual([])
  })

  it('keeps a mention right after a URL ends', () => {
    expect(texts('https://x.io/a then QRK-2')).toEqual(['QRK-2'])
  })

  it('never returns overlapping spans; the earlier, longer mention wins', () => {
    const spans = scanNativeChatChips('docs/QRK-38/a1b2c3d.md and a1b2c3d')
    expect(spans.map((span) => span.text)).toEqual(['docs/QRK-38/a1b2c3d.md', 'a1b2c3d'])
    for (let index = 1; index < spans.length; index += 1) {
      expect(spans[index]!.start).toBeGreaterThanOrEqual(spans[index - 1]!.end)
    }
  })

  it('filters by kind after settling overlaps', () => {
    expect(
      scanNativeChatChips('docs/QRK-38/x.md QRK-39', { kinds: ['issue'] }).map((s) => s.text)
    ).toEqual(['QRK-39'])
  })

  it('returns nothing for an empty or oversized run', () => {
    expect(scanNativeChatChips('')).toEqual([])
    expect(scanNativeChatChips(`${'x '.repeat(10_001)}QRK-1`)).toEqual([])
  })
})

describe('scanNativeChatChips for inline code', () => {
  const inline = (code: string) => scanNativeChatChips(code, { source: 'inlineCode' })

  it('makes a chip of code that is entirely a path or a filename', () => {
    expect(inline('src/a.ts:4').map((span) => span.target)).toEqual([
      { kind: 'path', path: 'src/a.ts', line: 4 }
    ])
    expect(inline('logic.md')).toEqual([
      { start: 0, end: 8, text: 'logic.md', target: { kind: 'path', path: 'logic.md' } }
    ])
    expect(inline('Dockerfile.dev:2:3').map((span) => span.target)).toEqual([
      { kind: 'path', path: 'Dockerfile.dev', line: 2, column: 3 }
    ])
  })

  it('leaves ordinary inline code as code', () => {
    for (const code of [
      'see src/a.ts',
      'QRK-38',
      'a1b2c3d',
      'PR #770',
      'npm run x',
      '.env',
      'x.1',
      'https://x.io/a.ts'
    ]) {
      expect(inline(code)).toEqual([])
    }
  })

  it('respects the kind filter', () => {
    expect(inline('logic.md')).toHaveLength(1)
    expect(scanNativeChatChips('logic.md', { source: 'inlineCode', kinds: ['issue'] })).toEqual([])
  })
})

describe('chip keys', () => {
  it('round-trips every kind', () => {
    const all: NativeChatChipTarget[] = [
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' },
      { kind: 'path', path: 'src/a.ts' },
      { kind: 'path', path: 'src/a.ts', line: 3 },
      { kind: 'path', path: 'src/a.ts', line: 3, column: 9 },
      { kind: 'path', path: 'C:/repo/a.ts', line: 12 }
    ]
    for (const target of all) {
      expect(parseNativeChatChipKey(nativeChatChipKey(target))).toEqual(target)
    }
  })

  it('rejects keys it did not produce', () => {
    for (const key of [
      '',
      'issue:',
      'pr:0',
      'pr:x',
      'commit:XYZ1234',
      'commit:abc',
      'tag:v1',
      'path:'
    ]) {
      expect(parseNativeChatChipKey(key)).toBeNull()
    }
  })

  it('batches each distinct target once, in first-seen order', () => {
    const spans = scanNativeChatChips('QRK-1 a/b.ts QRK-1 PR #2 a/b.ts a/b.ts:3')
    expect(distinctNativeChatChipTargets(spans).map(nativeChatChipKey)).toEqual([
      'issue:QRK-1',
      'path:a/b.ts',
      'pr:2',
      'path:a/b.ts:3'
    ])
  })
})
