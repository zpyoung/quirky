import { wordsOfCode } from '../../shared/fork-loops/loop-reason-text'

/** The words for a code the host sent; one that only a newer host has is spelled out. */
export function textOfCode(texts: Readonly<Record<string, string>>, code: string): string {
  return texts[code] ?? wordsOfCode(code)
}
