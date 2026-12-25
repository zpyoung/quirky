import type { Node } from '@babel/types'
import { shortDigest } from '../content-digest'
import type { SourceRange } from './module-facts'

type Span = Pick<Node, 'start' | 'end'>

/** Turns parser offsets into the line numbers the host cites and into digests of passages. */
export class SourceText {
  private readonly lineStarts = [0]
  /** The text with a blank for every character of a comment. */
  private readonly code: string

  constructor(
    private readonly text: string,
    comments: readonly Span[] = []
  ) {
    // Only `\n` ends a line for the host, while the parser also counts U+2028.
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) {
      this.lineStarts.push(at + 1)
    }
    let end = 0
    const parts = comments.flatMap((comment) => {
      const from = end
      end = comment.end ?? end
      return [text.slice(from, comment.start ?? end), ' '.repeat(end - (comment.start ?? end))]
    })
    this.code = parts.join('') + text.slice(end)
  }

  slice({ start, end }: Span): string {
    return this.text.slice(start ?? 0, end ?? 0)
  }

  /** As `slice`, without the comments. */
  sliceCode({ start, end }: Span): string {
    return this.code.slice(start ?? 0, end ?? 0)
  }

  /** The text from the start of one node up to the start of the next. */
  between(from: Span, to: Span): string {
    return this.text.slice(from.start ?? 0, to.start ?? 0)
  }

  digest(node: Span): string {
    return shortDigest(this.slice(node))
  }

  range({ start, end }: Span): SourceRange {
    const [startLine, startColumn] = this.position(start ?? 0)
    const [endLine, endColumn] = this.position(end ?? 0)
    return [startLine, startColumn, endLine, endColumn]
  }

  private position(offset: number): [line: number, column: number] {
    let low = 0
    let high = this.lineStarts.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (this.lineStarts[middle]! <= offset) {
        low = middle
      } else {
        high = middle - 1
      }
    }
    return [low + 1, offset - this.lineStarts[low]!]
  }
}

const QUOTED = /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)/

/** Blanks count only inside quotes and between two words. */
const withoutLayout = (part: string): string =>
  part
    .split(QUOTED)
    .map((text, at) =>
      at % 2 === 1 ? text : text.replace(/\s+/g, ' ').replace(/ ?([^\w$ ]) ?/g, '$1')
    )
    .join('')
    .trim()

/** A digest that ignores how the parts are laid out. */
export function signatureDigest(parts: readonly string[]): string {
  return shortDigest(parts.map(withoutLayout).join('\n'))
}
