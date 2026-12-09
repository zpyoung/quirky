import { describe, expect, it } from 'vitest'
import {
  TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES,
  columnForTerminalFileLinkTap
} from '../../../shared/terminal-file-link-conformance'
import {
  extractTerminalFileLinkReadings,
  extractTerminalFileLinks,
  isPathInsideWorktree,
  resolveTerminalFileLink,
  toWorktreeRelativePath
} from './terminal-links'

// Every reading a host that checks files is offered.
function allReadings(lineText: string) {
  const { links, guesses } = extractTerminalFileLinkReadings(lineText)
  return [...links, ...guesses]
}

function readingsAt(lineText: string, column: number) {
  return allReadings(lineText)
    .filter((link) => column >= link.startIndex && column < link.endIndex)
    .map(({ pathText, line, column }) => ({ pathText, line, column }))
}

function pathTexts(lineText: string): string[] {
  return allReadings(lineText).map((link) => link.pathText)
}

describe('terminal path helpers', () => {
  describe('shared terminal file-link tap conformance', () => {
    // Desktop offers every reading at the tap and lets the host's existence check choose.
    it.each(TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES)('$name', (testCase) => {
      const readings = readingsAt(testCase.lineText, columnForTerminalFileLinkTap(testCase))
      if (testCase.expected) {
        expect(readings).toContainEqual(testCase.expected)
      } else {
        expect(readings).toEqual([])
      }
    })
  })

  it('keeps files of a workspace at the filesystem root inside it', () => {
    expect(isPathInsideWorktree('/etc/hosts', '/')).toBe(true)
    expect(toWorktreeRelativePath('/etc/hosts', '/')).toBe('etc/hosts')
  })

  describe('extractTerminalFileLinks bare-filename tokens', () => {
    it('does not treat regular URL hosts as local file paths', () => {
      expect(
        extractTerminalFileLinks(
          'PR opened: https://github.com/stablyai/orca-marketing-website/pull/82'
        )
      ).toEqual([])
    })

    it('does not double-link bare tokens that are part of an already-matched path', () => {
      const paths = pathTexts('./src/file.ts is the entry point')
      expect(paths).toContain('./src/file.ts')
      expect(paths).not.toContain('file.ts')
    })

    it('links compiler and test-runner locations that end in a colon', () => {
      const location = (lineText: string) =>
        extractTerminalFileLinks(lineText).map(({ pathText, line, column, displayText }) => ({
          pathText,
          line,
          column,
          displayText
        }))
      expect(location('    main_test.go:15: expected 1, got 2')).toEqual([
        { pathText: 'main_test.go', line: 15, column: null, displayText: 'main_test.go:15' }
      ])
      expect(location('foo.c:10:5: error: expected ;')).toEqual([
        { pathText: 'foo.c', line: 10, column: 5, displayText: 'foo.c:10:5' }
      ])
      expect(location('Makefile:12: *** missing separator.  Stop.')).toEqual([
        { pathText: 'Makefile', line: 12, column: null, displayText: 'Makefile:12' }
      ])
      expect(location('makefile:2: *** missing separator.  Stop.')).toEqual([
        { pathText: 'makefile', line: 2, column: null, displayText: 'makefile:2' }
      ])
      expect(location('GNUmakefile:2: *** missing separator.  Stop.')).toEqual([
        { pathText: 'GNUmakefile', line: 2, column: null, displayText: 'GNUmakefile:2' }
      ])
      expect(location('Containerfile:7 DL3008 warning: Pin versions in apt get install')).toEqual([
        { pathText: 'Containerfile', line: 7, column: null, displayText: 'Containerfile:7' }
      ])
      expect(location('——▶ justfile:3:7')).toEqual([
        { pathText: 'justfile', line: 3, column: 7, displayText: 'justfile:3:7' }
      ])
      expect(location('pkg/mod.py:1:0: C0114: Missing module docstring')).toEqual([
        { pathText: 'pkg/mod.py', line: 1, column: null, displayText: 'pkg/mod.py:1:0' }
      ])
      expect(location('src/a.ts:0:0: Parsing error')).toEqual([
        { pathText: 'src/a.ts', line: null, column: null, displayText: 'src/a.ts:0:0' }
      ])
    })
  })

  it('reads the line from Python traceback frames', () => {
    expect(readingsAt('  File "/home/u/app/main.py", line 42, in <module>', 12)).toEqual([
      { pathText: '/home/u/app/main.py', line: 42, column: null }
    ])
    expect(readingsAt('  File "main.py", line 7, in run', 9)).toEqual([
      { pathText: 'main.py', line: 7, column: null }
    ])
    expect(
      readingsAt('  File "/home/u/my project/main.py", line 42, in <module>', 20)
    ).toContainEqual({ pathText: '/home/u/my project/main.py', line: 42, column: null })
    expect(readingsAt('see "src/a.py" for details', 7)).toEqual([
      { pathText: 'src/a.py', line: null, column: null }
    ])
  })

  it('reads the line from .NET stack frames and Maven compiler errors', () => {
    expect(readingsAt('   at App.Main() in /src/App/Program.cs:line 12', 30)).toEqual([
      { pathText: '/src/App/Program.cs', line: 12, column: null },
      { pathText: '/src/App/Program.cs:line 12', line: null, column: null }
    ])
    // Why: spaced-path growth swallows `:line`, so that reading must drop it to name the file.
    expect(readingsAt('   at App.Main() in /home/u/my app/Program.cs:line 12', 22)).toContainEqual({
      pathText: '/home/u/my app/Program.cs',
      line: 12,
      column: null
    })
    expect(readingsAt('[ERROR] /home/u/app/Foo.java:[12,5] cannot find symbol', 20)).toEqual([
      { pathText: '/home/u/app/Foo.java', line: 12, column: 5 }
    ])
  })

  it('reads the line and column printed after a quoted path', () => {
    // Why every reading: a click keeps the first reading of a path, so none may drop the line.
    const spaced = readingsAt('"src/my file.ts":12:4', 3)
    expect(spaced).toContainEqual({ pathText: 'src/my file.ts', line: 12, column: 4 })
    expect(spaced).not.toContainEqual({ pathText: 'src/my file.ts', line: null, column: null })
    expect(readingsAt('"src/a.ts":12', 3)).toEqual([
      { pathText: 'src/a.ts', line: 12, column: null }
    ])
    // Compact JSON values are not line numbers.
    expect(readingsAt('{"src/a.ts":95,"dist/b.js":40213}', 3)).toEqual([
      { pathText: 'src/a.ts', line: null, column: null }
    ])
    expect(readingsAt('{"src/a.ts":95,"dist/b.js":40213}', 18)).toEqual([
      { pathText: 'dist/b.js', line: null, column: null }
    ])
    expect(readingsAt('{"src/a.ts":87.5,"src/b.ts":12e3}', 3)).toEqual([
      { pathText: 'src/a.ts', line: null, column: null }
    ])
    expect(readingsAt('{"src/a.ts":87.5,"src/b.ts":12e3}', 19)).toEqual([
      { pathText: 'src/b.ts', line: null, column: null }
    ])
    // Spaced JSON values are not line numbers either.
    expect(readingsAt('{"src/a.ts":95, "dist/b.js":4}', 3)).toEqual([
      { pathText: 'src/a.ts', line: null, column: null }
    ])
    expect(readingsAt('{"src/a.ts":95, "dist/b.js":4}', 19)).toEqual([
      { pathText: 'dist/b.js', line: null, column: null }
    ])
    expect(readingsAt('["src/a.ts":12:4]', 3)).toEqual([
      { pathText: 'src/a.ts', line: 12, column: 4 }
    ])
    expect(readingsAt('"src/a.ts":12:4, then', 3)).toEqual([
      { pathText: 'src/a.ts', line: 12, column: 4 }
    ])
  })

  it('reads a quoted path whose first word has a space', () => {
    expect(pathTexts("print(b'my dir/a.txt')")).toContain('my dir/a.txt')
    expect(pathTexts("open 'my dir/a.txt'")).toContain('my dir/a.txt')
    expect(pathTexts("other/'my dir/a.txt'")).not.toContain('my dir/a.txt')
    expect(pathTexts("'my file.txt'  'other file.md'")).toEqual(
      expect.arrayContaining(['my file.txt', 'other file.md'])
    )
    expect(pathTexts("can't open 'my dir/a.txt'")).toContain('my dir/a.txt')
    expect(pathTexts("see 'https://x.com/a b'")).toEqual([])
    expect(pathTexts('say "hello world" twice')).toEqual([])
    // Growth already reads it, so the quotes add no second copy.
    expect(pathTexts('File "/my dir/a.py", line 42')).toEqual(['/my', 'dir/a.py', '/my dir/a.py'])
  })

  describe('extractTerminalFileLinks local path tokens', () => {
    it('keeps Unicode path segments in the detected range', () => {
      expect(extractTerminalFileLinks('/tmp/报告.html').map((link) => link.displayText)).toEqual([
        '/tmp/报告.html'
      ])
      expect(
        extractTerminalFileLinks('docs/café/report.pdf').map((link) => link.displayText)
      ).toEqual(['docs/café/report.pdf'])
    })

    it('does not linkify root-only or relative trailing separator tokens', () => {
      expect(extractTerminalFileLinks('progress 1 / 3')).toEqual([])
      expect(extractTerminalFileLinks('/')).toEqual([])
      expect(extractTerminalFileLinks('./')).toEqual([])
      expect(extractTerminalFileLinks('../')).toEqual([])
      expect(extractTerminalFileLinks('~/')).toEqual([])
    })

    // A spaced guess must never hide the plain path; the host keeps whichever exists.

    it('detects framework route paths with bracket and paren segments', () => {
      const links = extractTerminalFileLinks(
        'Error in app/(shop)/products/[productId]/page.tsx:42:7'
      )
      expect(links).toHaveLength(1)
      expect(links[0]).toMatchObject({
        pathText: 'app/(shop)/products/[productId]/page.tsx',
        line: 42,
        column: 7,
        displayText: 'app/(shop)/products/[productId]/page.tsx:42:7'
      })
    })
  })

  it('resolves tilde-prefixed paths against explicit terminal home when cwd is outside home', () => {
    expect(
      resolveTerminalFileLink(
        {
          pathText: '~/Documents/Path/file_name',
          line: null,
          column: null,
          startIndex: 0,
          endIndex: 26,
          displayText: '~/Documents/Path/file_name'
        },
        '/workspace/project',
        '/home/alice'
      )
    ).toEqual({
      absolutePath: '/home/alice/Documents/Path/file_name',
      line: null,
      column: null
    })
  })

  it('keeps a path spanning prose apart from the paths written in it', () => {
    const { links, guesses } = extractTerminalFileLinkReadings(
      '● Wrote ~/x/notes.md. It covers setup and/or teardown.'
    )
    expect(links.map((link) => link.pathText)).toEqual(['~/x/notes.md', 'and/or'])
    expect(guesses.map((link) => link.pathText)).toContain('~/x/notes.md. It covers setup')
  })

  it.each([
    ['docs/가이드.md와 docs/설치.md를 고쳤습니다', ['docs/가이드.md', 'docs/설치.md']],
    ['package.json에 스크립트를 추가했습니다', ['package.json']],
    ['见src/a.ts文件已改', ['src/a.ts']],
    ['在src/config.json', ['src/config.json']],
    ['ファイルはdocs/メモ/a.mdです', ['docs/メモ/a.md']],
    ['在src/foo/메모', ['src/foo/메모']],
    ['打开 作业1/main.py文件', ['作业1/main.py']],
    ['資料2024/report.mdを開いて', ['資料2024/report.md']]
  ])('offers the paths in %s without the prose glued onto them', (line, paths) => {
    expect(pathTexts(line)).toEqual(expect.arrayContaining(paths))
  })

  it.each([
    ['文档/README.md', '/README.md'],
    ['见//host/share/a.ts', '//host/share/a.ts']
  ])('does not cut the folder name off %s into a root or share path', (line, cut) => {
    expect(pathTexts(line)).not.toContain(cut)
  })

  it.each([
    ['旧README.md', 'README.md'],
    ['仕様書v2.md', 'v2.md'],
    ['Übungen/blatt1.pdf', 'bungen/blatt1.pdf']
  ])('does not cut %s into a different file name', (line, cut) => {
    expect(pathTexts(line)).not.toContain(cut)
  })

  it('keeps a path cut from prose glued on its left a guess', () => {
    const { links, guesses } = extractTerminalFileLinkReadings('见src/a.ts文件已改')
    expect(links.map((link) => link.pathText)).not.toContain('src/a.ts')
    expect(guesses.map((link) => link.pathText)).toContain('src/a.ts')
  })

  it('keeps a bare name with glued prose a guess so a tap on prose still reaches the TUI', () => {
    const { links, guesses } = extractTerminalFileLinkReadings('console.log를 호출합니다')
    expect(links).toEqual([])
    expect(guesses.map((link) => link.pathText)).toEqual(['console.log'])
  })

  it.each([
    ['.', '.'],
    ['\\)', ')']
  ])('preserves filename punctuation %s in a Markdown file URI', (suffix, filenameSuffix) => {
    const destination = `file:///tmp/report.md${suffix}`
    expect(extractTerminalFileLinks(`[Open report](${destination})`)).toEqual([
      {
        pathText: `/tmp/report.md${filenameSuffix}`,
        line: null,
        column: null,
        startIndex: 14,
        endIndex: 14 + destination.length,
        displayText: destination
      }
    ])
  })

  it.each([
    ['src/a.ts#L10C5', 'src/a.ts', 10, 5],
    ['/tmp/a.ts#L10C5-L12', '/tmp/a.ts', 10, 5],
    ['/tmp/a.ts#L10', '/tmp/a.ts', 10, null],
    ['src/a.ts:10#L20C5', 'src/a.ts', 20, 5]
  ])(
    'reads the line and column of Markdown destination %s',
    (destination, pathText, line, column) => {
      expect(extractTerminalFileLinks(`[a.ts](${destination})`)).toMatchObject([
        { pathText, line, column }
      ])
    }
  )

  describe('plain-text file:// URIs', () => {
    it('does not also emit a bare-path link for the URI body', () => {
      const links = extractTerminalFileLinks('file:///Users/dev/quirky/report.html')
      expect(links.map((link) => link.displayText)).toEqual([
        'file:///Users/dev/quirky/report.html'
      ])
    })
  })
})
