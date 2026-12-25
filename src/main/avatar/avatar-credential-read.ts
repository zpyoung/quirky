import path from 'node:path'
import { isReadOnlyCommand, parseApprovedCommand } from './avatar-command-pattern'
import { isAccountRoot, namesCredentialFile } from './avatar-credential-path'

const SHELL_SEPARATORS = /[\s"'`\\;|&<>()]+/
const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'])
const SHELL_COMMAND_FLAG = /^-[A-Za-z]*c$/
const CONTENT_SEARCHES: ReadonlySet<string> = new Set(['grep', 'egrep', 'fgrep', 'rg'])
/** Print names, never what a file holds. */
const LISTINGS: ReadonlySet<string> = new Set(['ls', 'find'])

const SEARCH_SWITCHES =
  /^(-[nrRilwxcvHhoqsSFEGPIaLuUNpz.]+|-[ABCm]\d+|--(hidden|recursive|line-number|ignore-case|smart-case|fixed-strings|word-regexp|files-with-matches|count|no-heading|only-matching|no-ignore|color=\w+))$/

/** Flags that state what to look for themselves, wherever they stand, so every other word is a path. */
const SEARCH_TEXT_FLAG = /^(-[^-]*[ef]|--(reg[a-z]*|file)(=|$))/
const SHELL_EXPANDS = /[*?[{$]/

/** Whether the word at `index` stands in quotes of its own, after words that need none. */
function isQuotedWord(command: string, argv: readonly string[], index: number): boolean {
  let rest = command.trimStart()
  for (const word of argv.slice(0, index)) {
    if (!rest.startsWith(word)) {
      return false
    }
    rest = rest.slice(word.length).trimStart()
  }
  const word = argv[index] ?? ''
  return [`'${word}'`, `"${word}"`].some(
    (quoted) => rest.startsWith(quoted) && /^\s?$/.test(rest.charAt(quoted.length))
  )
}

/**
 * Where a search command states what to look for, which is text and not a path. Null when it isn't
 * certain, such as after a flag whose value could be a path.
 */
function searchTextIndex(command: string, argv: readonly string[]): number | null {
  const options = argv.includes('--') ? argv.slice(0, argv.indexOf('--')) : argv
  if (options.some((word) => SEARCH_TEXT_FLAG.test(word))) {
    return null
  }
  let index = 1
  while (index < argv.length) {
    const word = argv[index] ?? ''
    if (word === '--' || !word.startsWith('-')) {
      const text = word === '--' ? index + 1 : index
      return !SHELL_EXPANDS.test(argv[text] ?? '') || isQuotedWord(command, argv, text)
        ? text
        : null
    }
    const value = argv[index + 1] ?? ''
    if ((/^-[ABCm]$/.test(word) && /^\d+$/.test(value)) || (word === '-t' && /^\w+$/.test(value))) {
      index += 2
    } else if (SEARCH_SWITCHES.test(word)) {
      index += 1
    } else {
      return null
    }
  }
  return null
}

/** Where a shell's `-c` states the command it runs, or -1 when this isn't a shell. */
function innerCommandIndex(argv: readonly string[]): number {
  const shell = argv.findIndex((word) => SHELLS.has(path.posix.basename(word)))
  const flag = argv.findIndex(
    (word, index) => shell !== -1 && index > shell && SHELL_COMMAND_FLAG.test(word)
  )
  return flag === -1 ? -1 : argv.findIndex((word, index) => index > flag && !word.startsWith('-'))
}

/** Whether running this command could show an agent what a credential file holds. */
export function commandReadsCredentials(command: string): boolean {
  const parsed = parseApprovedCommand(command)
  if ('compound' in parsed) {
    return wordsReadCredentials(command.split(SHELL_SEPARATORS))
  }
  const { argv } = parsed
  const program = path.posix.basename(argv[0] ?? '')
  if (LISTINGS.has(program) && isReadOnlyCommand(command)) {
    return false
  }
  const inner = innerCommandIndex(argv)
  if (inner !== -1 && commandReadsCredentials(argv[inner] ?? '')) {
    return true
  }
  const judged = [
    SHELLS.has(program) ? inner : -1,
    CONTENT_SEARCHES.has(program) ? searchTextIndex(command, argv) : null
  ]
  return wordsReadCredentials(argv.filter((_, index) => !judged.includes(index)))
}

function wordsReadCredentials(words: readonly string[]): boolean {
  const readsFolders = words.some(
    (word) => word === '--no-index' || CONTENT_SEARCHES.has(path.posix.basename(word))
  )
  return words.some(
    (word) => namesCredentialFile(word, true) || (readsFolders && isAccountRoot(word))
  )
}

/** Whether a `Read` or `Grep` request could show an agent what a credential file holds. */
export function fileToolReadsCredentials(request: {
  toolName: string | null
  paths: readonly string[]
  glob: string | undefined
}): boolean {
  const { toolName, paths, glob } = request
  if (toolName !== 'Read' && toolName !== 'Grep') {
    return false
  }
  return (
    paths.some(
      (each) => namesCredentialFile(each, false) || (toolName === 'Grep' && isAccountRoot(each))
    ) ||
    (glob !== undefined && namesCredentialFile(glob, true))
  )
}
