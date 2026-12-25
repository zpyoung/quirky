import type { LanguageDiagnostic } from '../../../shared/plugins/language-navigation'

type Checked = { diagnostics: readonly LanguageDiagnostic[]; text: string }

/** Lines as the TypeScript compiler counts them. */
export const sourceLines = (text: string): string[] => text.split(/\r\n|[\n\r\u2028\u2029]/)

/** Splits what a check found by whether the same problem was there before. A problem that only moved
 *  is not new: it is known by its message and the line it is on. On a line that was rewritten the
 *  message alone has to do, but never where either line still stands in the other text. */
export function splitByBaseline(
  now: Checked,
  before: Checked
): { introduced: LanguageDiagnostic[]; existing: LanguageDiagnostic[] } {
  const keyed = ({ diagnostics, text }: Checked, other: Checked) => {
    const lines = sourceLines(text).map((line) => line.trim())
    const kept = new Set(sourceLines(other.text).map((line) => line.trim()))
    return diagnostics.map((each) => {
      const line = lines[each.range.startLine - 1] ?? ''
      const said = [each.code, each.message]
      return {
        each,
        onLine: JSON.stringify([...said, line]),
        rewritten: kept.has(line) ? null : JSON.stringify(said)
      }
    })
  }
  const old = keyed(before, now)
  const found = keyed(now, before)
  const existing = new Set<LanguageDiagnostic>()
  const unmatched = new Set(old)
  for (const key of ['onLine', 'rewritten'] as const) {
    const left = Map.groupBy(unmatched, (each) => each[key])
    for (const one of found) {
      const match =
        one[key] === null || existing.has(one.each) ? undefined : left.get(one[key])?.shift()
      if (match) {
        existing.add(one.each)
        unmatched.delete(match)
      }
    }
  }
  return {
    introduced: now.diagnostics.filter((each) => !existing.has(each)),
    existing: now.diagnostics.filter((each) => existing.has(each))
  }
}
