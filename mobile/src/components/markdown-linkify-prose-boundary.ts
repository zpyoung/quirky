import type MarkdownIt from 'markdown-it'
import { findProseUrlEnd, splitAtProseUrlTerminators } from '../../../src/shared/prose-url-boundary'

type Linkify = MarkdownIt['linkify']

export function endLinkifyUrlsAtProsePunctuation(linkify: Linkify): void {
  const match = linkify.match.bind(linkify)
  const matchAtStart = linkify.matchAtStart.bind(linkify)
  linkify.match = (text) => {
    const pieces = splitAtProseUrlTerminators(text)
    if (pieces.length === 1) {
      return match(text)
    }
    const links: NonNullable<ReturnType<Linkify['match']>> = []
    let offset = 0
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index]
      if (index % 2 === 0) {
        for (const link of match(piece) ?? []) {
          links.push({ ...link, index: link.index + offset, lastIndex: link.lastIndex + offset })
        }
      }
      offset += piece.length
    }
    return links.length > 0 ? links : null
  }
  linkify.matchAtStart = (text) => {
    const end = findProseUrlEnd(text)
    return matchAtStart(end === -1 ? text : text.slice(0, end))
  }
}
