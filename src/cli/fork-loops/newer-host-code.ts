/** The words for a code the host sent, or the code itself when a newer host has one of its own. */
export function textOfCode(texts: Readonly<Record<string, string>>, code: string): string {
  return texts[code] ?? code
}
