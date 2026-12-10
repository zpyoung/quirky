import { BrowserError } from './browser-error'

/** Batch matches agent-browser's splitter; top-level argv also preserves quoted empty words. */
export function splitAgentBrowserCommandLine(
  input: string,
  { keepEmptyWords = false }: { keepEmptyWords?: boolean } = {}
): string[] {
  const args: string[] = []
  let value = ''
  let quotedWord = false
  let quote: '"' | "'" | null = null
  let escaped = false
  for (const char of input.trim()) {
    if (escaped) {
      value += char
      escaped = false
    } else if (char === '\\' && quote !== "'") {
      escaped = true
    } else if (quote) {
      if (char === quote) {
        quote = null
        quotedWord = keepEmptyWords
      } else {
        value += char
      }
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (/\s/.test(char)) {
      if (value || quotedWord) {
        args.push(value)
        value = ''
        quotedWord = false
      }
    } else {
      value += char
    }
  }
  if (escaped) {
    value += '\\'
  }
  if (quote) {
    throw new BrowserError('invalid_argument', 'Browser command has an unclosed quote.')
  }
  if (value || quotedWord) {
    args.push(value)
  }
  return args
}
