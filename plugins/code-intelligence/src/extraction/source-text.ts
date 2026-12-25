import type { Node } from '@babel/types'
import { shortDigest } from '../content-digest'
import type { SourceRange } from './module-facts'

type Span = Pick<Node, 'start' | 'end'>

/** Turns parser offsets into the line numbers the host cites and into digests of passages. */
export class SourceText {
  private readonly lineStarts = [0]

  constructor(private readonly text: string) {
    // Only `\n` ends a line for the host, while the parser also counts U+2028.
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) {
      this.lineStarts.push(at + 1)
    }
  }

  slice({ start, end }: Span): string {
    return this.text.slice(start ?? 0, end ?? 0)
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

/** A digest that ignores how the parts are laid out across lines. */
export function signatureDigest(parts: readonly string[]): string {
  return shortDigest(parts.map((part) => part.replace(/\s+/g, ' ').trim()).join('\n'))
}
