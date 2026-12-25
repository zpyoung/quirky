// Whether a command an agent ran is one the repository permits. Anything a shell could turn into a
// second command, a pipe or a redirect is not that command.

import { basename, normalize, relative, resolve, isAbsolute } from 'node:path'

const PLAIN = /[^\s'"\\;&|<>()$`*?[\]{}~#!\n\r]/

/** The words of one plain command, or null when a shell would do anything more with it. */
export function commandWords(command: string): string[] | null {
  const words: string[] = []
  let word: string | null = null
  let quote: "'" | '"' | null = null
  const text = command.trim().replaceAll('{files}', '\u0000')
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index)
    if (quote) {
      if (char === quote) {
        quote = null
      } else if (quote === '"' && /[$`\\]/.test(char)) {
        return null
      } else {
        word = (word ?? '') + char
      }
    } else if (char === "'" || char === '"') {
      quote = char
      word ??= ''
    } else if (char === ' ' || char === '\t') {
      if (word !== null) {
        words.push(word)
        word = null
      }
    } else if (char === '\\' && index + 1 < text.length && text.charAt(index + 1) !== '\n') {
      index += 1
      word = (word ?? '') + text.charAt(index)
    } else if (PLAIN.test(char)) {
      word = (word ?? '') + char
    } else {
      return null
    }
  }
  if (quote) {
    return null
  }
  if (word !== null) {
    words.push(word)
  }
  return words.length === 0 ? null : words.map((each) => each.replaceAll('\u0000', '{files}'))
}

/** `sh -c '<command>'`, which some agents wrap every command in. */
function unwrapped(command: string): string {
  const words = commandWords(command)
  return words?.length === 3 &&
    ['sh', 'bash', 'zsh'].includes(basename(words[0] ?? '')) &&
    ['-c', '-lc'].includes(words[1] ?? '')
    ? (words[2] ?? command)
    : command
}

export type PermittedRun = {
  /** Workspace-relative files the run named, sorted. */
  files: string[]
  /** The command says it runs at the workspace root, so an earlier `cd` can't have moved it. */
  placed: boolean
}

/** Reads `command` as a run of `template` in `directory`; null when it is anything else. */
export function permittedRun(
  command: string,
  template: string,
  directory: string,
  cwd?: string
): PermittedRun | null {
  let line = unwrapped(command).trim()
  let placed = false
  const moved = /^cd\s+(\S+|'[^']+'|"[^"$`\\]+")\s+&&\s+/.exec(line)
  if (moved) {
    const target = commandWords(moved[1] ?? '')?.[0]
    if (!target || !isAbsolute(target) || resolve(target) !== resolve(directory)) {
      return null
    }
    line = line.slice(moved[0].length)
    placed = true
  } else if (cwd !== undefined) {
    if (resolve(directory, cwd) !== resolve(directory)) {
      return null
    }
    placed = true
  }
  const words = commandWords(line.replace(/\s2>&1$/, ''))
  const expected = commandWords(template)
  if (!words || !expected) {
    return null
  }
  const at = expected.indexOf('{files}')
  if (at === -1) {
    return words.length === expected.length &&
      words.every((word, index) => word === expected[index])
      ? { files: [], placed }
      : null
  }
  const after = expected.length - at - 1
  const files = words.slice(at, words.length - after)
  const around = [...words.slice(0, at), ...words.slice(words.length - after)]
  const wanted = expected.filter((_word, index) => index !== at)
  if (
    files.length === 0 ||
    words.length < expected.length ||
    around.length !== wanted.length ||
    around.some((word, index) => word !== wanted[index])
  ) {
    return null
  }
  const named = files.map((file) =>
    file.startsWith('-') ? null : isAbsolute(file) ? relative(directory, file) : normalize(file)
  )
  if (named.some((file) => file === null || file.startsWith('..') || file === '.')) {
    return null
  }
  return { files: [...new Set(named.flatMap((file) => file ?? []))].sort(), placed }
}
