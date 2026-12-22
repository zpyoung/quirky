import { describe, expect, it } from 'vitest'
import { isMobileMermaidLanguage } from './mobile-mermaid-language'
import { normalizeMobileMarkdownPreviewHtml } from './mobile-markdown-preview-html'

describe('isMobileMermaidLanguage', () => {
  it.each(['mermaid', 'Mermaid', ' MERMAID '])('matches %j', (language) => {
    expect(isMobileMermaidLanguage(language)).toBe(true)
  })

  it.each([undefined, '', 'ts', 'mermaidx'])('rejects %j', (language) => {
    expect(isMobileMermaidLanguage(language)).toBe(false)
  })
})

describe('normalizeMobileMarkdownPreviewHtml', () => {
  it('normalizes common README HTML into readable Markdown preview text', () => {
    const normalized = normalizeMobileMarkdownPreviewHtml(`
<h1 align="center">
  <a href="https://onOrca.dev"><img src="resources/build/icon.png" alt="Quirky" width="64" /></a>
  Quirky
</h1>

<p align="center">
  <a href="https://github.com/stablyai/orca/stargazers"><img src="https://badgen.net/github/stars/stablyai/orca" alt="GitHub stars" /></a>
  <strong>The AI Orchestrator</strong><br/>
  Run Codex side-by-side.
</p>
`)

    expect(normalized).toContain('# [Quirky](https://onOrca.dev)')
    expect(normalized).toContain('[GitHub stars](https://github.com/stablyai/orca/stargazers)')
    expect(normalized).toContain('**The AI Orchestrator**')
    expect(normalized).not.toContain('<h1')
    expect(normalized).not.toContain('<img')
  })

  it('preserves documented HTML entities while normalizing preview HTML', () => {
    expect(
      normalizeMobileMarkdownPreviewHtml('<p>Use <code>&amp;lt;button&amp;gt;</code></p>')
    ).toBe('Use `&lt;button&gt;`')
  })

  it.each([
    '```html\n<div>x</div>\n```',
    '```ts\nconst x: Array<string> = []\n```',
    '```ts\nconst x: Array<string> = []',
    'Use `Array<string>` here',
    '1 < 2 and 3 > 1',
    'Array<string> in prose',
    'Promise<Result> in prose',
    'Promise<Array<string>> in prose',
    'Map<string, Array<number>> in prose',
    'type Box<T = string> = { value: T }',
    'type Box<T extends object, Value = string> = { value: Value }',
    'a<b=c>',
    '<T> is a type parameter',
    '<mailto:quirky@example.com>',
    '<ftp://example.com/file>',
    '<tel:+15551234567>',
    '<https://example.com>',
    'Replace <your-api-key> now',
    'Use <insert name here> next'
  ])('keeps code and non-tag angle brackets as written: %j', (text) => {
    expect(normalizeMobileMarkdownPreviewHtml(text)).toBe(text)
  })

  it.each([
    [
      "<https://en.wikipedia.org/wiki/O'Brien> <svg>hidden</svg>",
      "<https://en.wikipedia.org/wiki/O'Brien> hidden"
    ],
    [
      '<span title="</your-api-key>"></span> Replace <your-api-key> now',
      'Replace <your-api-key> now'
    ],
    ['<span title="</string>"></span> Array<string> now', 'Array<string> now'],
    [
      '<span title=</your-api-key>></span> Replace <your-api-key> now',
      'Replace <your-api-key> now'
    ],
    ['<span title=</string>></span> Array<string> now', 'Array<string> now'],
    ['<div>Readable text</div>', 'Readable text'],
    ['<p>Logo<svg viewBox="0 0 1 1"><g><path d="M0 > 0"/></g></svg> done</p>', 'Logo done'],
    ['Logo<svg/onload=alert(1)><path/></svg> done', 'Logo done'],
    ['Logo<svg=invalid><path/></svg> done', 'Logo done'],
    ['Logo<svg=invalid>Hi', 'LogoHi'],
    ['Logo<SVG=invalid>Hi', 'LogoHi'],
    ['Logo<path=invalid>Hi', 'LogoHi'],
    ['Logo<p=invalid>Hi', 'LogoHi'],
    ['Logo<strong=invalid>Hi', 'LogoHi'],
    ['Logo<math=invalid>Hi', 'LogoHi'],
    ['Logo<foo=invalid>Hi', 'LogoHi'],
    ['Logo<my-widget=invalid>Hi', 'LogoHi'],
    ['Logo<my-widget disabled>Hi', 'LogoHi'],
    ['<svg=invalid><path/>', ''],
    ['Logo<my-widget=invalid>Hi</my-widget> done', 'LogoHi done'],
    ['<SVG><PATH/></SVG>', ''],
    ['Logo<svg>Hi<path>there', 'LogoHithere'],
    ['Logo<p>Hi', 'LogoHi'],
    ['Logo<B>Hi', 'LogoHi'],
    ['Logo<strong>Hi', 'LogoHi'],
    ['Logo<center>Hi <font>there <marquee>now', 'LogoHi there now'],
    ['<center>Title</center>', 'Title'],
    ['<my-widget>Hi</my-widget>', 'Hi'],
    ['<my:widget>', ''],
    ['<svg:path>', ''],
    ['Logo<foo>Hi</foo> done', 'LogoHi done'],
    ['</1>Logo<svg>Hi</svg> done', '</1>LogoHi done'],
    ['Logo<svg>Hi</svg   > done', 'LogoHi done'],
    ['&lt;svg&gt;&lt;path/&gt;&lt;/svg&gt;', '<svg><path/></svg>'],
    ['<p>Use &lt;svg&gt; icons</p>', 'Use <svg> icons'],
    ['<p title="a > b">x</p>', 'x'],
    ["<p title='a > b'>x</p>", 'x'],
    ['<img alt="a > b">', 'a > b'],
    ['<a title="a > b" href="https://example.com">link</a>', '[link](https://example.com)'],
    ['<a href="https://example.com">first <a href="https://example.com">second', 'first second'],
    [
      '<a-widget href="https://wrong.example">custom</a-widget> <a href="https://example.com">real</a>',
      'custom [real](https://example.com)'
    ],
    [
      '<a data-href="https://wrong.example" href="https://example.com">real</a>',
      '[real](https://example.com)'
    ],
    [
      '<a title="see href=https://wrong.example" href="https://example.com">real</a>',
      '[real](https://example.com)'
    ],
    ['<a data-href="https://wrong.example">plain</a>', 'plain'],
    ['<img data-alt="wrong" alt="right">', 'right'],
    [
      '<a:widget href="https://wrong.example">custom</a:widget> <a href="https://example.com">real</a>',
      'custom [real](https://example.com)'
    ],
    [
      '<a=invalid href="https://wrong.example">bad <a href="https://example.com">real</a>',
      'bad [real](https://example.com)'
    ],
    [
      '<a href="https://wrong.example"/>bad <a href="https://example.com">real</a>',
      'bad [real](https://example.com)'
    ],
    [
      '<a href="https://wrong.example">bad <a href="https://example.com">real</a>',
      'bad [real](https://example.com)'
    ],
    ['before<p title="unterminated>middle<svg><path/></svg>after', 'beforemiddleafter'],
    ['before<p title=x<svg><path/></svg>after', 'beforeafter'],
    ['<p>first</p><p>second', 'first\nsecond'],
    ['<strong>first</strong><strong>second', '**first**second'],
    ['<strong-widget>custom</strong-widget> <strong>real</strong>', 'custom **real**'],
    ['Logo<strong=invalid>Hi <strong>real</strong> done', 'LogoHi **real** done'],
    ['Logo<strong />Hi <strong>real</strong> done', 'LogoHi **real** done'],
    ['<strong>bad <strong>real</strong> done', 'bad **real** done'],
    [`${'<p>x'.repeat(4096)}</p>`, `${'x'.repeat(4095)}\nx`]
  ])('strips known HTML from %j', (html, readable) => {
    expect(normalizeMobileMarkdownPreviewHtml(html)).toBe(readable)
  })

  it('preserves angle brackets inside Markdown code produced from HTML code tags', () => {
    expect(normalizeMobileMarkdownPreviewHtml('<p>Use <code>Array&lt;string&gt;</code></p>')).toBe(
      'Use `Array<string>`'
    )
    expect(
      normalizeMobileMarkdownPreviewHtml('<p>Use <code>&lt;div&gt;x&lt;/div&gt;</code></p>')
    ).toBe('Use `<div>x</div>`')
  })

  it('does not replace literal code placeholder text in markdown prose', () => {
    const literalPlaceholder = '\uE000QUIRKY_MD_CODE_0\uE000'
    expect(normalizeMobileMarkdownPreviewHtml(`${literalPlaceholder} and \`Array<string>\``)).toBe(
      `${literalPlaceholder} and \`Array<string>\``
    )
  })
})

const marker = '\uE000QUIRKY_MD_CODE_'
const suffix = '\uE000'

describe('mobile Markdown code placeholder collisions', () => {
  it.each([0, 1, 2, 15, 128, 16384])('preserves a literal marker with %i underscores', (length) => {
    const literal = `${marker}${'_'.repeat(length)}0${suffix}`
    const input = `${literal} and \`Array<string>\`\n\n\`\`\`html\n<p>literal</p>\n\`\`\``
    expect(normalizeMobileMarkdownPreviewHtml(input)).toBe(input)
  })

  it('handles adjacent markers and repeated maximum suffixes', () => {
    const literal = `${marker}${marker}__0${suffix}${marker}__1${suffix}${marker}_2${suffix}`
    expect(normalizeMobileMarkdownPreviewHtml(`<p>${literal} and \`<div>\`</p>`)).toBe(
      `${literal} and \`<div>\``
    )
  })

  it('preserves authored markers across generated suffix orders and HTML islands', () => {
    let seed = 173
    for (let sample = 0; sample < 500; sample++) {
      const literals: string[] = []
      for (let index = 0; index < 8; index++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        literals.push(`${marker}${'_'.repeat(seed % 32)}${index}${suffix}`)
      }
      const text = literals.join(' ') + ' and `Array<string>`'
      expect(normalizeMobileMarkdownPreviewHtml(`<p>${text}</p>`)).toBe(text)
    }
  })
})
