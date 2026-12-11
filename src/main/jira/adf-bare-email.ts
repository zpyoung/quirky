type EmailSpan = { start: number; end: number }

const LOCAL = /^[a-z0-9.!#$%&'*+/=?^_{|}~-]$/i
const DOMAIN = /^[a-z0-9-]$/i

export function bareEmailSpans(value: string): EmailSpan[] {
  const spans: EmailSpan[] = []
  let acceptedEnd = 0
  for (let at = value.indexOf('@'); at !== -1; at = value.indexOf('@', at + 1)) {
    let start = at
    while (start > acceptedEnd && LOCAL.test(value[start - 1])) {
      start--
    }
    if (start === at || (start === acceptedEnd && acceptedEnd > 0)) {
      continue
    }
    let labelLength = 0
    let labels = 0
    let validEnd = at + 1
    for (let end = at + 1; end < value.length; end++) {
      const char = value[end]
      if (DOMAIN.test(char)) {
        labelLength++
        if (labels > 0) {
          validEnd = end + 1
        }
      } else if (char === '.' && labelLength > 0) {
        labels++
        labelLength = 0
      } else {
        break
      }
    }
    if (validEnd > at + 1) {
      spans.push({ start, end: validEnd })
      acceptedEnd = validEnd
    }
  }
  return spans
}
