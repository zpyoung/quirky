import type { ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ExtraProps } from 'streamdown'
import { describe, expect, it } from 'vitest'
import { ChatMarkdown, type ChatMarkdownExtension } from '../markdown'
import {
  DIRECTIVE_VISUAL_PLACEHOLDER_PROPERTIES,
  createRemarkDirectiveVisuals
} from './directive-visual-syntax'

const NONCE = 'nonce-123'

function Probe(props: ComponentProps<'div'> & ExtraProps): React.JSX.Element {
  const nonce = 'data-quirky-visual' in props ? props['data-quirky-visual'] : undefined
  if (nonce !== NONCE) {
    return <div className={props.className}>{props.children}</div>
  }
  const title = 'data-quirky-visual-title' in props ? props['data-quirky-visual-title'] : undefined
  const file = 'data-quirky-visual-file' in props ? props['data-quirky-visual-file'] : undefined
  return (
    <span data-visual={String(file)}>
      {typeof title === 'string' ? `[${title}]` : '[untitled]'}
    </span>
  )
}

function extensionWith(claims: Set<string>): ChatMarkdownExtension {
  return {
    remarkPlugins: [createRemarkDirectiveVisuals({ nonce: NONCE, claims })],
    sanitize: {
      tagNames: ['div'],
      attributes: { div: [...DIRECTIVE_VISUAL_PLACEHOLDER_PROPERTIES] }
    },
    components: { div: Probe }
  }
}

function render(content: string, options?: { streaming?: boolean; claims?: Set<string> }): string {
  return renderToStaticMarkup(
    <ChatMarkdown
      text={content}
      streaming={options?.streaming ?? false}
      onOpenLink={() => {}}
      extension={extensionWith(options?.claims ?? new Set())}
    />
  )
}

function mountedFiles(markup: string): string[] {
  return [...markup.matchAll(/data-visual="([^"]+)"/g)].map((match) => match[1] ?? '')
}

const LINE = '::quirky-visual{file="usage.html" title="Usage by day"}'

describe('createRemarkDirectiveVisuals', () => {
  it('mounts a directive on its own line with its title', () => {
    const markup = render(`Here it is:\n\n${LINE}\n\nThat is the trend.`)
    expect(mountedFiles(markup)).toEqual(['usage.html'])
    expect(markup).toContain('[Usage by day]')
    expect(markup).not.toContain('::quirky-visual')
    expect(markup).toContain('That is the trend.')
  })

  it('splits a paragraph that runs straight into and out of the directive', () => {
    const markup = render(`Here it is:\n${LINE}\nThat is the trend.`)
    expect(mountedFiles(markup)).toEqual(['usage.html'])
    expect(markup).toContain('Here it is:')
    expect(markup).toContain('That is the trend.')
  })

  it('mounts at the very end of the reply without a trailing newline', () => {
    expect(mountedFiles(render(`Intro\n\n${LINE}`))).toEqual(['usage.html'])
  })

  it('accepts CRLF line endings and up to three spaces of indent', () => {
    expect(mountedFiles(render(`Intro\r\n\r\n   ${LINE}\r\n\r\nAfter`))).toEqual(['usage.html'])
  })

  it.each([
    ['fenced code', `\`\`\`\n${LINE}\n\`\`\``],
    ['tilde fenced code', `~~~md\n${LINE}\n~~~`],
    ['indented code', `Intro\n\n    ${LINE}`],
    ['inline code', `Use \`${LINE}\` to show a chart.`],
    ['a block quote', `> ${LINE}`],
    ['a list item', `- ${LINE}`],
    ['an ordered list item', `1. ${LINE}`],
    ['mid-sentence', `See ${LINE} here`],
    ['a malformed directive', '::quirky-visual{file="../usage.html"}'],
    ['an unclosed directive', '::quirky-visual{file="usage.html"'],
    ['trailing prose on the line', `${LINE} done`]
  ])('leaves it as text inside %s', (_name, content) => {
    const markup = render(content)
    expect(mountedFiles(markup)).toEqual([])
    expect(markup).toContain('::quirky-visual')
  })

  it('does not mount a raw HTML placeholder forged in the reply', () => {
    const markup = render(
      `<div data-quirky-visual="${NONCE}" data-quirky-visual-file="usage.html">x</div>\n\nafter`
    )
    expect(mountedFiles(markup)).toEqual([])
  })

  it('caps how many visuals one reply mounts and shows the rest as text', () => {
    const lines = Array.from(
      { length: 10 },
      (_, index) => `::quirky-visual{file="chart-${index}.html"}`
    )
    const markup = render(lines.join('\n\n'))
    expect(mountedFiles(markup)).toEqual(
      Array.from({ length: 8 }, (_, index) => `chart-${index}.html`)
    )
    expect(markup).toContain('chart-8.html')
    expect(markup).toContain('chart-9.html')
  })

  it('counts the cap across the blocks of a streaming reply', () => {
    const lines = Array.from(
      { length: 10 },
      (_, index) => `::quirky-visual{file="chart-${index}.html"}`
    )
    const markup = render(lines.join('\n\n'), { streaming: true })
    expect(mountedFiles(markup)).toHaveLength(8)
  })

  it('keeps reference links defined after the directive working', () => {
    const markup = render(`See [the docs][d].\n\n${LINE}\n\n[d]: https://example.com/docs`)
    expect(mountedFiles(markup)).toEqual(['usage.html'])
    expect(markup).toContain('href="https://example.com/docs"')
  })

  it('renders other markdown unchanged around it', () => {
    const markup = render(`# Title\n\n${LINE}\n\n| a | b |\n| - | - |\n| 1 | 2 |`)
    expect(mountedFiles(markup)).toEqual(['usage.html'])
    expect(markup).toContain('<table')
  })

  it('shows the directive as text without the extension', () => {
    const markup = renderToStaticMarkup(<ChatMarkdown text={LINE} onOpenLink={() => {}} />)
    expect(markup).toContain('::quirky-visual')
  })
})
