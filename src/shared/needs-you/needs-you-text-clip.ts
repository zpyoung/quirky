import { AVATAR_ORIGINAL_TEXT_MAX } from '../avatar/avatar-types'

function notShownLine(omitted: number): string {
  return `\n\n… ${omitted.toLocaleString('en-US')} more characters aren't shown here. Open where this came from to read all of it before you answer.`
}

/**
 * Fits `text` in `max` characters. Text that doesn't fit ends, at a line break
 * when one is near, with a line saying how much is missing, so nobody answers words they never saw.
 */
export function clippedForNeedsYou(text: string, max = AVATAR_ORIGINAL_TEXT_MAX): string {
  if (text.length <= max) {
    return text
  }
  const room = max - notShownLine(text.length).length
  const lineEnd = text.lastIndexOf('\n', room)
  const kept = text.slice(0, lineEnd > room - 400 ? lineEnd : room).trimEnd()
  return kept + notShownLine(text.length - kept.length)
}
