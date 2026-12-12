import type MarkdownIt from 'markdown-it'

const OPENER = '<![CDATA['
// A literal `]]>` is written `]]]]><![CDATA[>`, so a `]]>` followed by a reopener is data.
const SPLIT = ']]]]><![CDATA[>'
const TERMINATOR = /\]\]>(?!<!\[CDATA\[>)/

/** The data a CDATA block holds: its wrapper gone and every split terminator joined back up. */
function cdataText(block: string): string {
  const inner = block.slice(OPENER.length)
  const end = inner.search(TERMINATOR)
  const head = (end < 0 ? inner : inner.slice(0, end)).replace(/^\n/, '').replace(/\n$/, '')
  const tail = end < 0 ? '' : inner.slice(end + 3).replace(/\n$/, '')
  return (head + tail).split(SPLIT).join(']]>')
}

/**
 * A CDATA block is data: it runs through blank lines to its real terminator, and the phone draws its
 * text as it is, never as Markdown or cleaned-up HTML.
 */
export function mobileMarkdownCdataBlock(markdown: MarkdownIt): void {
  markdown.block.ruler.before(
    'html_block',
    'mobile_cdata_block',
    (state, start, end, silent) => {
      const lineText = (line: number): string =>
        state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]!)
      if (state.sCount[start]! - state.blkIndent >= 4 || !lineText(start).startsWith(OPENER)) {
        return false
      }
      if (silent) {
        return true
      }
      let next = start
      while (next < end && (next === start || state.sCount[next]! >= state.blkIndent)) {
        next += 1
        if (TERMINATOR.test(lineText(next - 1))) {
          break
        }
      }
      const token = state.push('mobile_cdata_block', '', 0)
      token.map = [start, next]
      token.content = cdataText(state.getLines(start, next, state.blkIndent, true))
      state.line = next
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote'] }
  )
}
