import { mergeAttributes, type PasteRuleFinder, type PasteRuleMatch } from '@tiptap/core'
import Link from '@tiptap/extension-link'
import { findProseUrlEnd, splitAtProseUrlTerminators } from '../../../../shared/prose-url-boundary'

function isFileUri(href: unknown): href is string {
  return typeof href === 'string' && /^file:/i.test(href.trim())
}

// Linkify reads CJK punctuation as part of a url, so pasted text is matched one prose piece at a time.
function findBetweenProseTerminators(find: PasteRuleFinder): PasteRuleFinder {
  if (typeof find !== 'function') {
    return find
  }
  return (text, event) => {
    const matches: PasteRuleMatch[] = []
    let offset = 0
    splitAtProseUrlTerminators(text).forEach((piece, index) => {
      if (index % 2 === 0) {
        for (const match of find(piece, event) ?? []) {
          matches.push({ ...match, index: match.index + offset })
        }
      }
      offset += piece.length
    })
    return matches
  }
}

// Non-ASCII spaces are valid in a bare destination, so they stay as written.
const DESTINATION_BREAKING_CHARACTER = /[\p{Cc} <>]|\\(?![\p{L}\p{N}])/gu
const TITLE_BREAKING_CHARACTER = /"|\\(?=[!-/:-@[-`{-~]|$)/g

function hasBalancedParentheses(text: string): boolean {
  let depth = 0
  for (const character of text) {
    if (character === '(') {
      depth += 1
    } else if (character === ')') {
      depth -= 1
      if (depth < 0) {
        return false
      }
    }
  }
  return depth === 0
}

function encodeLinkDestination(href: string): string {
  // Why: whole-href encoding would double-encode %20, and `<...>` reparses as raw inline HTML.
  const encoded = href.replace(DESTINATION_BREAKING_CHARACTER, (character) =>
    encodeURIComponent(character)
  )
  return hasBalancedParentheses(encoded)
    ? encoded
    : encoded.replaceAll('(', '%28').replaceAll(')', '%29')
}

export const RichMarkdownLink = Link.extend({
  addOptions() {
    const parent = this.parent!()
    return {
      ...parent,
      // Typed autolinks cannot be shortened, so a url run into CJK prose stays plain text.
      shouldAutoLink: (url) => findProseUrlEnd(url) === -1 && parent.shouldAutoLink(url)
    }
  },
  addPasteRules() {
    const rules = this.parent?.() ?? []
    for (const rule of rules) {
      rule.find = findBetweenProseTerminators(rule.find)
    }
    return rules
  },
  // Why: Tiptap blanks file: hrefs in clipboard HTML, so copy/paste dropped those links. Admitting
  // them only in HTML transfer keeps autolink and plain-URL paste rules ignoring bare file: text.
  parseHTML() {
    return [
      {
        tag: 'a[href]',
        getAttrs: (dom) => (isFileUri(dom.getAttribute('href')) ? null : false)
      },
      ...(this.parent?.() ?? [])
    ]
  },
  renderHTML({ HTMLAttributes, mark }) {
    if (isFileUri(HTMLAttributes.href)) {
      return ['a', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0]
    }
    return this.parent?.({ HTMLAttributes, mark }) ?? ['a', HTMLAttributes, 0]
  },
  renderMarkdown: (node, helpers, ctx) => {
    const attrs = {
      ...node.attrs,
      href: encodeLinkDestination(node.attrs?.href ?? ''),
      title: (node.attrs?.title ?? '').replace(TITLE_BREAKING_CHARACTER, '\\$&')
    }
    return Link.config.renderMarkdown?.({ ...node, attrs }, helpers, ctx) ?? ''
  }
})
