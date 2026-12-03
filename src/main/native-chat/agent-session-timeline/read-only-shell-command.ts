const READ_ONLY_PROGRAMS = new Set([
  'basename',
  'cat',
  'cd',
  'cmp',
  'date',
  'df',
  'diff',
  'dirname',
  'du',
  'echo',
  'egrep',
  'fd',
  'fgrep',
  'file',
  'grep',
  'head',
  'jq',
  'ls',
  'nl',
  'printf',
  'pwd',
  'readlink',
  'realpath',
  'rg',
  'stat',
  'tail',
  'tree',
  'true',
  'type',
  'wc',
  'which'
])

const READ_ONLY_GIT_COMMANDS = new Set([
  'blame',
  'cat-file',
  'describe',
  'diff',
  'grep',
  'log',
  'ls-files',
  'ls-tree',
  'merge-base',
  'rev-list',
  'rev-parse',
  'shortlog',
  'show',
  'status'
])

const FIND_ACTIONS_THAT_WRITE = new Set([
  '-delete',
  '-exec',
  '-execdir',
  '-fls',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-ok',
  '-okdir'
])

const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g
const SUBSTITUTION = /`|\$\(|[<>]\(/
const HARMLESS_REDIRECT = /\d*&?>>?\s*\/dev\/null|\d*>&\d+/g
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

function gitIsReadOnly(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (arg === '-C' || arg === '-c') {
      index += 1
      continue
    }
    if (arg.startsWith('-')) {
      continue
    }
    return (
      READ_ONLY_GIT_COMMANDS.has(arg) &&
      !args.slice(index + 1).some((rest) => rest.startsWith('--output'))
    )
  }
  return false
}

function segmentIsReadOnly(segment: string): boolean {
  const words = segment.trim().split(/\s+/).filter(Boolean)
  const start = words.findIndex((word) => !ASSIGNMENT.test(word))
  if (start === -1) {
    return true
  }
  const program = words[start]?.split('/').at(-1) ?? ''
  const args = words.slice(start + 1)
  if (program === 'git') {
    return gitIsReadOnly(args)
  }
  if (program === 'find') {
    return !args.some((arg) => FIND_ACTIONS_THAT_WRITE.has(arg))
  }
  if (program === 'sed') {
    return args.includes('-n') && !args.some((arg) => /^-[a-zA-Z]*i|^--in-place/.test(arg))
  }
  return READ_ONLY_PROGRAMS.has(program)
}

/**
 * Whether a shell command can only read: every command in it is a known reader, with no
 * substitution and no redirect into a file. Quoted text is never parsed, so a command this cannot
 * read with confidence counts as one that may write.
 */
export function isReadOnlyShellCommand(command: string): boolean {
  const unquoted = command.replace(QUOTED, 'Q')
  if (SUBSTITUTION.test(unquoted)) {
    return false
  }
  const unredirected = unquoted.replace(HARMLESS_REDIRECT, ' ')
  if (unredirected.includes('>')) {
    return false
  }
  return unredirected.split(/&&|\|\||[;|&\n]/).every(segmentIsReadOnly)
}
