import type MarkdownIt from 'markdown-it'

const MAX_MATH_LENGTH = 4096

export function mobileMarkdownMathRules(markdown: MarkdownIt): void {
  markdown.inline.ruler.before('escape', 'mobile_math_inline', (state, silent) => {
    const { src, pos, posMax } = state
    const opener = src.startsWith('\\(', pos)
      ? '\\('
      : src.startsWith('$$', pos)
        ? '$$'
        : src[pos] === '$'
          ? '$'
          : null
    if (!opener) {
      return false
    }
    const from = pos + opener.length
    if (from >= posMax || (/\s/.test(src.charAt(from)) && opener === '$')) {
      return false
    }
    const closer = opener === '\\(' ? '\\)' : opener
    const mightBePrice = opener === '$' && /\d/.test(src.charAt(from))
    const limit = Math.min(posMax, from + MAX_MATH_LENGTH + closer.length)
    for (let index = from; index + closer.length <= limit; index++) {
      const char = src[index]
      if (char === '\n' || (mightBePrice && /\s/.test(src.charAt(index)))) {
        return false
      }
      if (src.startsWith(closer, index)) {
        if (
          index === from ||
          (opener === '$' &&
            (/\s/.test(src.charAt(index - 1)) || /[\d$]/.test(src.charAt(index + 1))))
        ) {
          return false
        }
        if (!silent) {
          const token = state.push('mobile_math_inline', '', 0)
          const content = src.slice(from, index)
          token.content =
            opener === '$' && content.startsWith('`') && content.endsWith('`')
              ? content.slice(1, -1)
              : content
          token.markup = opener
        }
        state.pos = index + closer.length
        return true
      }
      if (char === '\\') {
        index++
      }
    }
    return false
  })

  markdown.block.ruler.before('fence', 'mobile_math_block', (state, start, end, silent) => {
    if (state.sCount[start]! - state.blkIndent >= 4) {
      return false
    }
    const first = state.src.slice(state.bMarks[start]! + state.tShift[start]!, state.eMarks[start]!)
    const opener = first.startsWith('$$') ? '$$' : first.startsWith('\\[') ? '\\[' : null
    if (!opener || first.length > MAX_MATH_LENGTH) {
      return false
    }
    const closer = opener === '$$' ? '$$' : '\\]'
    let content = first.slice(opener.length)
    let line = start
    while (!content.trimEnd().endsWith(closer)) {
      if (
        ++line >= end ||
        state.sCount[line]! < state.blkIndent ||
        content.length >= MAX_MATH_LENGTH
      ) {
        return false
      }
      const from = state.bMarks[line]! + state.tShift[line]!
      const to = state.eMarks[line]!
      if (content.length + to - from >= MAX_MATH_LENGTH) {
        return false
      }
      content += `\n${state.src.slice(from, to)}`
    }
    content = content.trimEnd().slice(0, -closer.length).trim()
    if (!content) {
      return false
    }
    if (!silent) {
      const token = state.push('mobile_math_block', '', 0)
      token.block = true
      token.content = content
      token.map = [start, line + 1]
      state.line = line + 1
    }
    return true
  })
}
