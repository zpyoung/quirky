import { Lexer, Parser, TextRenderer } from 'marked'

/** Collapses every run of whitespace so wrapped terminal text compares with its source. */
export function compact(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Inline markdown as a terminal agent draws it: emphasis, strikethrough and link markup removed.
 * With `webLinkDestinations`, a labelled web link is drawn as "label (url)", as Codex does by default.
 */
export function renderedText(
  markdown: string,
  options: { webLinkDestinations?: boolean } = {}
): string {
  const parser = new Parser()
  const renderer = new TextRenderer()
  renderer.strong = ({ tokens }) => parser.parseInline(tokens, renderer)
  renderer.em = ({ tokens }) => parser.parseInline(tokens, renderer)
  renderer.del = ({ tokens }) => parser.parseInline(tokens, renderer)
  renderer.link = ({ tokens, href, text }) => {
    const label = parser.parseInline(tokens, renderer)
    return options.webLinkDestinations && /^https?:\/\//i.test(href) && text !== href
      ? `${label} (${href})`
      : label
  }
  return compact(parser.parseInline(Lexer.lexInline(markdown), renderer))
}
