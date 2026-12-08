import { describe, expect, it } from 'vitest'
import { createNativeChatFileHref, routeNativeChatHref } from './native-chat-href-routing'

describe('routeNativeChatHref', () => {
  it('classifies web and mail links', () => {
    expect(routeNativeChatHref('https://example.com/docs')).toEqual({
      kind: 'web',
      url: 'https://example.com/docs'
    })
    expect(routeNativeChatHref(' mailto:dev@example.com ')).toEqual({
      kind: 'web',
      url: 'mailto:dev@example.com'
    })
  })

  it('parses relative file hrefs and line fragments', () => {
    expect(routeNativeChatHref('docs/plan.md?plain=1#line-7')).toEqual({
      kind: 'file',
      pathText: 'docs/plan.md',
      line: 7,
      column: null
    })
    expect(routeNativeChatHref('docs/plan.md#usage')).toEqual({
      kind: 'file',
      pathText: 'docs/plan.md',
      line: null,
      column: null
    })
  })

  it('decodes relative and file URI paths', () => {
    expect(routeNativeChatHref('docs/release%20notes.md')).toEqual({
      kind: 'file',
      pathText: 'docs/release notes.md',
      line: null,
      column: null
    })
    expect(routeNativeChatHref('file:///Users/me/wt/My%20File.tsx#L12')).toEqual({
      kind: 'file',
      pathText: '/Users/me/wt/My File.tsx',
      line: 12,
      column: null
    })
  })

  it('keeps Windows drive paths out of the scheme filter', () => {
    expect(routeNativeChatHref(String.raw`C:\repo\src\index.ts`)).toEqual({
      kind: 'file',
      pathText: String.raw`C:\repo\src\index.ts`,
      line: null,
      column: null
    })
  })

  it('routes encoded renderer file targets without treating Windows drives as schemes', () => {
    expect(
      routeNativeChatHref(createNativeChatFileHref(String.raw`C:\repo\report.docx:12`))
    ).toEqual({
      kind: 'file',
      pathText: String.raw`C:\repo\report.docx:12`,
      line: null,
      column: null
    })
    expect(routeNativeChatHref(createNativeChatFileHref('/tmp/report.html'))).toEqual({
      kind: 'file',
      pathText: '/tmp/report.html',
      line: null,
      column: null
    })
  })

  it('bounds nested renderer file target decoding', () => {
    let href = '/tmp/report.html'
    for (let depth = 0; depth < 4; depth += 1) {
      href = createNativeChatFileHref(` ${href}`)
    }
    expect(routeNativeChatHref(href)).toEqual({
      kind: 'file',
      pathText: '/tmp/report.html',
      line: null,
      column: null
    })

    expect(routeNativeChatHref(createNativeChatFileHref(` ${href}`))).toEqual({ kind: 'none' })
  })

  it('keeps wrapped location text literal', () => {
    expect(routeNativeChatHref(createNativeChatFileHref('My C# App/Program.cs'))).toEqual({
      kind: 'file',
      pathText: 'My C# App/Program.cs',
      line: null,
      column: null
    })
    expect(routeNativeChatHref(createNativeChatFileHref('assets/icon%20big.png?v'))).toEqual({
      kind: 'file',
      pathText: 'assets/icon%20big.png?v',
      line: null,
      column: null
    })
  })

  it.each([
    '/repo/report:12',
    '/repo/report:0',
    '/repo/report:12:4',
    ' leading and trailing ',
    '/repo/ leading ',
    'notes%23?#.md',
    'https:notes.md',
    'file:notes.md',
    '#quirky-native-chat-file=notes.md'
  ])('preserves the exact literal path %j without URL or location interpretation', (pathText) => {
    expect(routeNativeChatHref(createNativeChatFileHref(pathText, 'literal'))).toEqual({
      kind: 'file',
      pathText,
      line: null,
      column: null,
      pathKind: 'literal'
    })
  })

  it('rejects an empty or malformed literal-path wrapper', () => {
    expect(routeNativeChatHref(createNativeChatFileHref('', 'literal'))).toEqual({ kind: 'none' })
    expect(routeNativeChatHref('#quirky-native-chat-file-path=%ZZ')).toEqual({ kind: 'none' })
  })

  it('reads a bare file name with a line suffix as a file, not a scheme', () => {
    expect(routeNativeChatHref('README.md:5')).toEqual({
      kind: 'file',
      pathText: 'README.md:5',
      line: null,
      column: null
    })
    expect(routeNativeChatHref('App.tsx:12:3')).toEqual({
      kind: 'file',
      pathText: 'App.tsx:12:3',
      line: null,
      column: null
    })
    expect(routeNativeChatHref('localhost:3000')).toEqual({ kind: 'none' })
  })

  it('drops anchors, unknown schemes, malformed file URIs, and empty hrefs', () => {
    expect(routeNativeChatHref('#section')).toEqual({ kind: 'none' })
    expect(routeNativeChatHref(undefined)).toEqual({ kind: 'none' })
    expect(routeNativeChatHref('editor://file/x.ts')).toEqual({ kind: 'none' })
    expect(routeNativeChatHref('javascript:alert(1)')).toEqual({ kind: 'none' })
    expect(routeNativeChatHref('file:///tmp/%E0%A4%A.txt')).toEqual({ kind: 'none' })
  })
})

it.each([
  ['src/a.ts#L12C5', 'src/a.ts', 12, 5],
  ['src/a.ts#L12C5-L14C2', 'src/a.ts', 12, 5],
  ['src/a.ts#L12C5?x=1', 'src/a.ts', 12, 5],
  ['src/a.ts#L12#L20C5', 'src/a.ts', 12, null],
  ['src/a.ts#L12C0', 'src/a.ts', 12, null],
  ['file:///tmp/a.ts#L12C5', '/tmp/a.ts', 12, 5],
  ['src/a.ts:10#L20C5', 'src/a.ts', 20, 5],
  ['src/a.ts:10:3#L20', 'src/a.ts', 20, null],
  ['file:///tmp/a.ts:10#L20C5', '/tmp/a.ts', 20, 5]
])('keeps the line and column of fragment %s', (href, pathText, line, column) => {
  expect(routeNativeChatHref(href)).toEqual({ kind: 'file', pathText, line, column })
})

it.each(['Dockerfile:2', 'makefile:2', 'GNUmakefile:2', 'Containerfile:7'])(
  'routes the known extensionless file location %s as a file, not a URL scheme',
  (href) => {
    expect(routeNativeChatHref(href)).toEqual({
      kind: 'file',
      pathText: href,
      line: null,
      column: null
    })
  }
)
