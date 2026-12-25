import { Node } from '@tiptap/core'
import {
  rawMarkdownSourceParseRules,
  renderRawMarkdownSourceHtml
} from './raw-markdown-html-source-dom'
import { createMarkdownTokenizerStart } from './markdown-tokenizer-start'
import {
  skipInlineTransportStartScan,
  type RichMarkdownSourceKind,
  type RichMarkdownSourceTransport
} from './rich-markdown-source-transport'

export function createRichMarkdownLiteral(transport: RichMarkdownSourceTransport) {
  return createRawSourceNode({
    name: 'richMarkdownLiteral',
    kind: 'literal',
    inline: true,
    transport,
    marker: 'data-rich-markdown-literal'
  })
}

export function createRawMarkdownHtmlInline(transport: RichMarkdownSourceTransport) {
  return createRawSourceNode({
    name: 'rawMarkdownHtmlInline',
    kind: 'inline-html',
    // Ordered-list continuation lines are lexed inline only, so block envelopes can land here.
    fallbackKind: 'block-html',
    inline: true,
    transport,
    marker: 'data-raw-markdown-html-inline',
    className: 'raw-markdown-html-inline'
  })
}

function createRawSourceNode({
  name,
  kind,
  fallbackKind,
  inline,
  transport,
  marker,
  className
}: {
  name: string
  kind: RichMarkdownSourceKind
  fallbackKind?: RichMarkdownSourceKind
  inline: boolean
  transport: RichMarkdownSourceTransport
  marker: string
  className?: string
}) {
  return Node.create({
    name,
    inline,
    group: inline ? 'inline' : 'block',
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        value: {
          default: '',
          rendered: false
        }
      }
    },

    // Why: converting embedded HTML tags into placeholder tokens before the
    // markdown parser runs keeps marked's built-in paragraph tokenization intact
    // while still letting Quirky round-trip the raw markup verbatim.
    markdownTokenName: name,
    markdownTokenizer: {
      name,
      level: inline ? 'inline' : 'block',
      start: inline
        ? skipInlineTransportStartScan
        : createMarkdownTokenizerStart(transport.startFor(kind)),
      tokenize(src) {
        const matched =
          transport.match(src, kind) ?? (fallbackKind ? transport.match(src, fallbackKind) : null)
        if (!matched) {
          return undefined
        }

        return {
          type: name,
          raw: matched.raw,
          text: matched.value,
          block: !inline
        }
      }
    },
    parseMarkdown: (token, helpers) => {
      if (token.type !== name) {
        return []
      }

      return helpers.createNode(name, {
        value: typeof token.text === 'string' ? token.text : ''
      })
    },
    renderMarkdown: (node) => (typeof node.attrs?.value === 'string' ? node.attrs.value : ''),
    renderText: ({ node }) => (typeof node.attrs.value === 'string' ? node.attrs.value : ''),

    parseHTML() {
      return rawMarkdownSourceParseRules({ inline, kind, marker, className })
    },

    renderHTML({ HTMLAttributes, node }) {
      return renderRawMarkdownSourceHtml({ inline, kind, marker, className }, HTMLAttributes, node)
    }
  })
}

export function createRawMarkdownHtmlBlock(transport: RichMarkdownSourceTransport) {
  return createRawSourceNode({
    name: 'rawMarkdownHtmlBlock',
    kind: 'block-html',
    inline: false,
    transport,
    marker: 'data-raw-markdown-html-block',
    className: 'raw-markdown-html-block'
  })
}
