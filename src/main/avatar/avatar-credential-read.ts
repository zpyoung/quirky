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

/**
 * Where a search command states what to look for, which is text and not a path. Null when it isn't
 * certain, such as after `-e` or a flag whose value could be a path.
 */
function searchTextIndex(argv: readonly string[]): number | null {
  for (let index = 1; index < argv.length; index += 1) {
    const word = argv[index] ?? ''
    if (word === '--') {
      return index + 1
    }
    if (!word.startsWith('-')) {
      return index
    }
    if (/^-[ABCm]$/.test(word) && /^\d+$/.test(argv[index + 1] ?? '')) {
      index += 1
    } else if (word === '-t' && /^\w+$/.test(argv[index + 1] ?? '')) {
      index += 1
    } else if (!SEARCH_SWITCHES.test(word)) {
      return null
    }
  }
  return null
}

/** Whether running this command could show an agent what a credential file holds. */
export function commandReadsCredentials(command: string): boolean {
  const parsed = parseApprovedCommand(command)
  const argv = 'argv' in parsed ? parsed.argv : null
  const program = path.posix.basename(argv?.[0] ?? '')
  if (argv !== null && LISTINGS.has(program) && isReadOnlyCommand(command)) {
    return false
  }
  const shell = argv?.findIndex((word) => SHELLS.has(path.posix.basename(word))) ?? -1
  if (argv !== null && shell !== -1) {
    const flag = argv.findIndex((word, index) => index > shell && SHELL_COMMAND_FLAG.test(word))
    if (flag !== -1 && commandReadsCredentials(argv[flag + 1] ?? '')) {
      return true
    }
  }
  const searchText = argv !== null && CONTENT_SEARCHES.has(program) ? searchTextIndex(argv) : null
  const words = (argv ?? command.split(SHELL_SEPARATORS)).filter((_, index) => index !== searchText)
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
