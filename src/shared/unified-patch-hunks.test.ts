import { describe, expect, it } from 'vitest'
import { parseUnifiedPatchHunks } from './unified-patch-hunks'

const patch = (...rows: string[]): string => `${rows.join('\n')}\n`

const HEADERS = ['diff --git a/a.ts b/a.ts', 'index 1..2 100644', '--- a/a.ts', '+++ b/a.ts']

const TWO_HUNKS = patch(
  ...HEADERS,
  '@@ -1,3 +1,3 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
  '@@ -20 +20,2 @@ fn',
  ' twenty',
  '+added'
)

describe('parseUnifiedPatchHunks', () => {
  it('splits a patch into hunks with both sides and their ranges', () => {
    const [first, second, ...rest] = parseUnifiedPatchHunks('a.ts', TWO_HUNKS)

    expect(rest).toEqual([])
    expect(first).toMatchObject({
      header: '@@ -1,3 +1,3 @@',
      oldStart: 1,
      oldCount: 3,
      newStart: 1,
      newCount: 3,
      oldLines: ['one\n', 'two\n', 'three\n'],
      newLines: ['one\n', 'TWO\n', 'three\n'],
      complete: true
    })
    expect(first?.lines.map((line) => line.kind)).toEqual([
      'context',
      'removed',
      'added',
      'context'
    ])
    expect(second).toMatchObject({ oldStart: 20, oldCount: 1, newCount: 2, complete: true })
    expect(second?.lines[1]).toMatchObject({ kind: 'added', newLine: 21, text: 'added' })
  })

  it('derives the id from SHA-256, so every runtime agrees', () => {
    const [hunk] = parseUnifiedPatchHunks(
      'src/é.ts',
      patch('@@ -10,2 +12,2 @@', ' keep', '-old ✓', '+new ✓')
    )
    expect(hunk?.id).toBe('c76036c272d6fc7d')
  })

  it('keeps an id when only the new side moves, and changes it with path, position or text', () => {
    const id = (path: string, header: string, added = 'b'): string | undefined =>
      parseUnifiedPatchHunks(path, patch(header, '-a', `+${added}`))[0]?.id
    const base = id('a.ts', '@@ -5 +5 @@')

    expect(base).toMatch(/^[0-9a-f]{16}$/)
    expect(id('a.ts', '@@ -5 +9 @@')).toBe(base)
    expect(id('b.ts', '@@ -5 +5 @@')).not.toBe(base)
    expect(id('a.ts', '@@ -6 +5 @@')).not.toBe(base)
    expect(id('a.ts', '@@ -5 +5 @@', 'c')).not.toBe(base)
  })

  it('marks which side has no newline at the end of the file', () => {
    const [hunk] = parseUnifiedPatchHunks(
      'a.ts',
      patch('@@ -1 +1 @@', '-last', '\\ No newline at end of file', '+last')
    )
    expect(hunk).toMatchObject({ oldLines: ['last'], newLines: ['last\n'], complete: true })

    const [context] = parseUnifiedPatchHunks(
      'a.ts',
      patch('@@ -1,2 +1,2 @@', '-a', '+b', ' end', '\\ No newline at end of file')
    )
    expect(context).toMatchObject({ oldLines: ['a\n', 'end'], newLines: ['b\n', 'end'] })
    expect(context?.lines).toHaveLength(3)
  })

  it('keeps carriage returns as part of the text', () => {
    const [crlf] = parseUnifiedPatchHunks('a.ts', patch('@@ -1 +1 @@', '-a\r', '+b\r'))
    const [lf] = parseUnifiedPatchHunks('a.ts', patch('@@ -1 +1 @@', '-a', '+b'))

    expect(crlf).toMatchObject({ oldLines: ['a\r\n'], newLines: ['b\r\n'], complete: true })
    expect(crlf?.id).not.toBe(lf?.id)
  })

  it('reads a created file', () => {
    const [hunk] = parseUnifiedPatchHunks(
      'new.ts',
      patch('new file mode 100644', '--- /dev/null', '+++ b/new.ts', '@@ -0,0 +1,2 @@', '+a', '+b')
    )
    expect(hunk).toMatchObject({ oldStart: 0, oldCount: 0, oldLines: [], newCount: 2 })
    expect(hunk?.complete).toBe(true)
  })

  it('reads a deleted file', () => {
    const [hunk] = parseUnifiedPatchHunks(
      'old.ts',
      patch(
        'deleted file mode 100644',
        '--- a/old.ts',
        '+++ /dev/null',
        '@@ -1,2 +0,0 @@',
        '-a',
        '-b'
      )
    )
    expect(hunk).toMatchObject({ newStart: 0, newCount: 0, newLines: [], oldCount: 2 })
    expect(hunk?.complete).toBe(true)
  })

  it('reads the edits of a renamed file, and no hunks for a pure rename', () => {
    const rename = ['diff --git a/a.ts b/b.ts', 'rename from a.ts', 'rename to b.ts']

    expect(parseUnifiedPatchHunks('b.ts', patch('similarity index 100%', ...rename))).toEqual([])
    expect(
      parseUnifiedPatchHunks(
        'b.ts',
        patch(...rename, '--- a/a.ts', '+++ b/b.ts', '@@ -1 +1 @@', '-a', '+b')
      )
    ).toHaveLength(1)
  })

  it('treats lines that look like headers as content inside a hunk', () => {
    const hunks = parseUnifiedPatchHunks(
      'a.md',
      patch('@@ -1,2 +1,2 @@', '--- a/fake', '-diff --git a/x b/x', '+++ b/fake', '+@@ -9 +9 @@')
    )

    expect(hunks).toHaveLength(1)
    expect(hunks[0]).toMatchObject({
      oldLines: ['-- a/fake\n', 'diff --git a/x b/x\n'],
      newLines: ['++ b/fake\n', '@@ -9 +9 @@\n'],
      complete: true
    })
  })

  it('stops a hunk at its counted lines, before the next file header', () => {
    const [hunk] = parseUnifiedPatchHunks(
      'a.ts',
      patch('@@ -1 +1 @@', '-a', '+b', '--- a/next', '+++ b/next')
    )
    expect(hunk).toMatchObject({ oldLines: ['a\n'], newLines: ['b\n'] })
    expect(hunk?.lines).toHaveLength(2)
  })

  it('reads a blank context line git wrote without its marker', () => {
    const [hunk] = parseUnifiedPatchHunks('a.ts', patch('@@ -1,2 +1,2 @@', '', '-a', '+b'))
    expect(hunk).toMatchObject({ oldLines: ['\n', 'a\n'], complete: true })
    expect(hunk?.lines).toHaveLength(3)
  })

  it('marks a hunk that was cut short as incomplete', () => {
    const cut = TWO_HUNKS.slice(0, TWO_HUNKS.indexOf('+added'))
    expect(parseUnifiedPatchHunks('a.ts', cut).map((hunk) => hunk.complete)).toEqual([true, false])

    const midLine = TWO_HUNKS.slice(0, -3)
    expect(
      parseUnifiedPatchHunks('a.ts', midLine, { truncated: true }).map((hunk) => hunk.complete)
    ).toEqual([true, false])
  })

  it('does not trust the last hunk when a cut may have removed its no-newline note', () => {
    const full = '@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file\n'
    const cut = full.slice(0, full.indexOf('\\ No newline'))
    expect(parseUnifiedPatchHunks('a.ts', full)[0]?.complete).toBe(true)
    expect(parseUnifiedPatchHunks('a.ts', cut, { truncated: true })[0]?.complete).toBe(false)
  })

  it('finds no hunks in a binary patch', () => {
    expect(
      parseUnifiedPatchHunks('a.png', patch('Binary files a/a.png and b/a.png differ'))
    ).toEqual([])
  })
})
