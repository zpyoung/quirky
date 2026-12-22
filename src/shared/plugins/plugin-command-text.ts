// How plugin-supplied text is shown where a person decides about it: the approval dialog, the
// terminal and refusals.

/** Escapes invisible and direction-changing characters, so a value reads as what it is. */
export function visiblePluginText(text: string): string {
  return text.replace(
    /[\p{C}\u2028\u2029]/gu,
    (character) => `\\u${character.codePointAt(0)!.toString(16).padStart(4, '0')}`
  )
}

/** A command line with every word that could read as more or less than one word quoted. */
export function pluginCommandText(words: readonly string[]): string {
  return visiblePluginText(
    words.map((word) => (/^[^\s"'\\\p{C}]+$/u.test(word) ? word : JSON.stringify(word))).join(' ')
  )
}
