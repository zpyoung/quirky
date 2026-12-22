import { describe, expect, it } from 'vitest'
import {
  detectFilePathSegments,
  isFilePathCodeSpan,
  normalizeFilePath,
  splitFilePathLineSuffix
} from './markdown-file-path-detection'

const text = (value: string) => ({ type: 'text', value })
const file = (value: string, path = value) => ({ type: 'file', value, path })
const filesIn = (input: string) =>
  detectFilePathSegments(input).filter((segment) => segment.type === 'file')

describe('detectFilePathSegments', () => {
  it.each([
    ['prose without a path', 'just some prose here', [text('just some prose here')]],
    [
      'a relative source path with surrounding prose',
      'Edit src/app/Main.tsx now',
      [text('Edit '), file('src/app/Main.tsx'), text(' now')]
    ],
    [
      'a leading ./, stripped from the path but displayed',
      'see ./lib/x.ts',
      [text('see '), file('./lib/x.ts', 'lib/x.ts')]
    ],
    ['a ../ parent-relative path', '../shared/util.ts', [file('../shared/util.ts')]],
    [
      'a POSIX absolute path in prose',
      'Wrote /Users/me/wt/src/app.tsx today',
      [text('Wrote '), file('/Users/me/wt/src/app.tsx'), text(' today')]
    ],
    ['a POSIX absolute path', '/repo/src/index.ts', [file('/repo/src/index.ts')]],
    ['a file at the POSIX root', '/root.ts', [file('/root.ts')]],
    ['a file at a drive root', String.raw`C:\root.ts`, [file(String.raw`C:\root.ts`)]],
    ['a file under ./', './root.ts', [file('./root.ts', 'root.ts')]],
    ['a file under ../', '../root.ts', [file('../root.ts')]],
    [
      'a :line suffix',
      'see src/foo.ts:42 here',
      [text('see '), file('src/foo.ts:42'), text(' here')]
    ],
    [
      'a colon tail that is not a line, left out',
      'edit src/foo.ts: then run',
      [text('edit '), file('src/foo.ts'), text(': then run')]
    ],
    [
      'an exponent-looking tail, left unparsed',
      'log src/app.ts:1e3 oops',
      [text('log '), file('src/app.ts'), text(':1e3 oops')]
    ],
    [
      'a percentage tail, left unparsed',
      'coverage src/app.ts:80% of lines',
      [text('coverage '), file('src/app.ts'), text(':80% of lines')]
    ],
    [
      'a scoped-package path with a segment-leading @',
      'open @types/react/index.d.ts here',
      [text('open '), file('@types/react/index.d.ts'), text(' here')]
    ]
  ])('segments %s', (_name, input, segments) => {
    expect(detectFilePathSegments(input)).toEqual(segments)
  })

  it.each([
    ['multiple paths in one run', 'a/b.ts and c/d/e.json', ['a/b.ts', 'c/d/e.json']],
    [
      'Windows relative, drive, and UNC paths',
      String.raw`Edit src\app\Main.tsx, C:\repo\config.json, and \\server\share\docs\readme.md`,
      [
        String.raw`src\app\Main.tsx`,
        String.raw`C:\repo\config.json`,
        String.raw`\\server\share\docs\readme.md`
      ]
    ],
    [
      'paths with :line:col and drive :line suffixes',
      '/wt/src/app.tsx:120:7 and C:\\repo\\a.ts:3',
      ['/wt/src/app.tsx:120:7', 'C:\\repo\\a.ts:3']
    ],
    [
      'a scope below node_modules',
      'node_modules/@scope/pkg/file.ts',
      ['node_modules/@scope/pkg/file.ts']
    ],
    [
      'a path in a long-but-under-cap run',
      `${'context '.repeat(200)}src/app/Main.tsx`,
      ['src/app/Main.tsx']
    ]
  ])('detects %s', (_name, input, paths) => {
    expect(filesIn(input)).toEqual(paths.map((path) => file(path)))
  })

  it.each([
    ['a bare filename without a slash', 'open Main.tsx please'],
    ['a URL', 'https://example.com/path/file.ts'],
    ['a URL with a line suffix', 'see https://example.com/path/file.ts:42 now'],
    ['a protocol-relative URL', 'load //cdn.example.com/lib/app.js'],
    ['a version number', 'upgraded to 1.2.3 today'],
    ['an unknown extension', 'path/to/thing.whatever'],
    ['a git URL with a mid-token @', 'clone git@github.com:user/repo.git'],
    ['an email-like path with a mid-token @', 'open user@host.com/path/file.txt'],
    ['a run with no dot', 'a/'.repeat(8192)],
    // Passes the dot precheck, so only the length cap bounds the pattern's backtracking.
    ['a dotted run over the length cap', 'a.b/'.repeat(2000)]
  ])('leaves %s as one text segment', (_name, input) => {
    expect(detectFilePathSegments(input)).toEqual([text(input)])
  })
})

describe('isFilePathCodeSpan', () => {
  it.each([
    'src/app/Main.tsx',
    String.raw`src\app\Main.tsx`,
    String.raw`C:\repo\Main.tsx`,
    String.raw`\\server\share\Main.tsx`,
    'package.json',
    '@types/react/index.d.ts',
    'node_modules/@scope/pkg/file.ts',
    '/Users/me/wt/src/app.tsx',
    'src/foo.ts:42',
    'src/foo.ts:42:7',
    'MobileNativeChatComposer.tsx:23',
    String.raw`C:\repo\Main.tsx:12`
  ])('accepts %s', (span) => {
    expect(isFilePathCodeSpan(span)).toBe(true)
  })

  it.each([
    'npm run build',
    'someVariable',
    'https://x.com/a.ts',
    'git@github.com:user/repo.git',
    'user@host.com/path/file.txt'
  ])('rejects %s', (span) => {
    expect(isFilePathCodeSpan(span)).toBe(false)
  })
})

describe('splitFilePathLineSuffix', () => {
  it.each([
    ['src/foo.ts:42', 'src/foo.ts', 42, null],
    ['src/foo.ts:42:7', 'src/foo.ts', 42, 7],
    [String.raw`C:\repo\a.ts`, String.raw`C:\repo\a.ts`, null, null],
    [String.raw`C:\repo\a.ts:12`, String.raw`C:\repo\a.ts`, 12, null],
    ['src/foo.ts', 'src/foo.ts', null, null],
    ['src/foo.ts:0', 'src/foo.ts:0', null, null]
  ])('splits %s', (input, path, line, column) => {
    expect(splitFilePathLineSuffix(input)).toEqual({ path, line, column })
  })
})

describe('normalizeFilePath', () => {
  it.each([
    ['./a/b.ts', 'a/b.ts'],
    [String.raw`.\a\b.ts`, String.raw`a\b.ts`],
    ['../a/b.ts', '../a/b.ts'],
    ['a/b.ts', 'a/b.ts']
  ])('normalizes %s to %s', (input, normalized) => {
    expect(normalizeFilePath(input)).toBe(normalized)
  })
})
