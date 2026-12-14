import { posix } from 'node:path'

export const WORKFLOW_READ_ONLY_DENY_REASON = 'Workflow is read-only until hand-off'

export type WorkflowToolInput = {
  tool: 'edit' | 'write' | 'bash' | 'other'
  path?: string
  command?: string
  /** The only place an agent may write during a read-only workflow. */
  scratchDir: string
  /** Host-owned: the agent reaches it only through `quirky plugin chat`, never by writing. */
  sessionFolder: string
  /** `fs.realpath` of `path`, or of its deepest existing ancestor for a file not yet created. */
  realPath?: string
  /** `fs.realpath` of `scratchDir`; `realPath` is compared against `scratchDir` when absent. */
  realScratchDir?: string
}

export type WorkflowToolVerdict = 'allow' | 'deny' | 'ask'

const READ_ONLY_COMMANDS = new Set([
  'cat',
  'ls',
  'find',
  'grep',
  'rg',
  'head',
  'tail',
  'wc',
  'pwd',
  'which',
  'date',
  'echo'
])
const READ_ONLY_GIT = new Set(['log', 'show', 'diff', 'status', 'blame', 'ls-files', 'rev-parse'])
const QUIRKY_READ_GROUPS = new Set(['skills', 'view'])
const FIND_WRITING_ACTIONS = /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/
// sed is not parsed for harm: only a line or range print passes, since any delimiter can hide w/e
const SED_ADDRESS = String.raw`(?:\d+|\$|/(?:[^/\\\n]|\\[^/\n])*/)`
const SED_PRINT_SCRIPT = new RegExp(`^${SED_ADDRESS}(?:,${SED_ADDRESS})?p$`)
const DOUBLE_QUOTE_ESCAPABLE = new Set(['$', '`', '"', '\\', '\n'])

function insideDir(path: string | undefined, dir: string): boolean {
  if (!path || !posix.isAbsolute(path) || !posix.isAbsolute(dir)) {
    return false
  }
  const relative = posix.relative(posix.normalize(dir), posix.normalize(path))
  return relative !== '..' && !relative.startsWith('../') && !posix.isAbsolute(relative)
}

function insideScratchDir(input: WorkflowToolInput): boolean {
  if (!insideDir(input.path, input.scratchDir)) {
    return false
  }
  return (
    input.realPath === undefined ||
    insideDir(input.realPath, input.realScratchDir ?? input.scratchDir)
  )
}

/**
 * The words of each command in a shell line, with quotes and escapes resolved the way a shell
 * would, or null when the line holds anything that cannot be judged read-only: an unbalanced
 * quote, a redirection, a substitution, a subshell, or a background `&` outside quotes.
 */
function shellSegments(command: string): string[][] | null {
  const segments: string[][] = []
  let words: string[] = []
  let word = ''
  let inWord = false
  const endWord = () => {
    if (inWord) {
      words.push(word)
      word = ''
      inWord = false
    }
  }
  const endSegment = () => {
    endWord()
    if (words.length > 0) {
      segments.push(words)
    }
    words = []
  }
  for (let i = 0; i < command.length; i += 1) {
    const ch = command.charAt(i)
    if (ch === "'") {
      const close = command.indexOf("'", i + 1)
      if (close === -1) {
        return null
      }
      word += command.slice(i + 1, close)
      inWord = true
      i = close
    } else if (ch === '"') {
      inWord = true
      let closed = false
      for (i += 1; i < command.length; i += 1) {
        const inner = command.charAt(i)
        if (inner === '"') {
          closed = true
          break
        }
        if (inner === '`' || (inner === '$' && command.charAt(i + 1) === '(')) {
          return null
        }
        if (inner === '\\') {
          const next = command.charAt(i + 1)
          if (DOUBLE_QUOTE_ESCAPABLE.has(next)) {
            i += 1
            word += next === '\n' ? '' : next
            continue
          }
        }
        word += inner
      }
      if (!closed) {
        return null
      }
    } else if (ch === '\\') {
      if (i + 1 >= command.length) {
        return null
      }
      i += 1
      const next = command.charAt(i)
      if (next !== '\n') {
        word += next
        inWord = true
      }
    } else if (ch === ' ' || ch === '\t') {
      endWord()
    } else if (ch === '\n' || ch === ';' || ch === '|') {
      endSegment()
    } else if (ch === '&') {
      if (command.charAt(i + 1) !== '&') {
        return null
      }
      i += 1
      endSegment()
    } else if (ch === '<' || ch === '>' || ch === '`' || ch === '(' || ch === ')') {
      return null
    } else if (ch === '$' && command.charAt(i + 1) === '(') {
      return null
    } else {
      word += ch
      inWord = true
    }
  }
  endSegment()
  return segments
}

function readOnlySegment(words: string[]): boolean {
  const [first, second] = words
  if (!first) {
    return true
  }
  if (first === 'quirky') {
    return (
      (second === 'plugin' && words[2] === 'chat') ||
      (second !== undefined && QUIRKY_READ_GROUPS.has(second))
    )
  }
  if (first === 'git') {
    return (
      second !== undefined &&
      READ_ONLY_GIT.has(second) &&
      !words.some((word) => word.startsWith('--output'))
    )
  }
  if (first === 'sed') {
    const flags = words.slice(1).filter((word) => /^-[a-zA-Z-]/.test(word))
    const script = words.slice(1).find((word) => !/^-[a-zA-Z-]/.test(word))
    return (
      flags.length > 0 &&
      flags.every((flag) => flag === '-n') &&
      script !== undefined &&
      SED_PRINT_SCRIPT.test(script)
    )
  }
  if (!READ_ONLY_COMMANDS.has(first)) {
    return false
  }
  if (first === 'find') {
    return !words.some((word) => FIND_WRITING_ACTIONS.test(word))
  }
  if (first === 'rg') {
    return !words.some((word) => word === '--pre' || word.startsWith('--pre='))
  }
  return true
}

/** Whether a shell line only reads: every segment a known read-only command. */
export function readOnlyBash(command: string | undefined): boolean {
  if (!command) {
    return false
  }
  const segments = shellSegments(command)
  return segments !== null && segments.length > 0 && segments.every(readOnlySegment)
}

/**
 * Whether the agent may run a tool call while a workflow is read-only. `deny` is final (the
 * agent is told why); `ask` falls through to the agent's own approval path, so the owner can still
 * allow what the policy cannot prove harmless.
 *
 * The function is pure and never touches the filesystem, so edit/write confinement follows
 * symlinks only when the caller passes `realPath` (and `realScratchDir` when scratch itself is
 * reached through a link). With `realPath` given, both the lexical and the real path must be inside
 * scratch; without it only the lexical path is checked, which a symlink in scratch defeats.
 */
export function workflowToolDecision(input: WorkflowToolInput): WorkflowToolVerdict {
  switch (input.tool) {
    case 'edit':
    case 'write':
      return insideScratchDir(input) ? 'allow' : 'deny'
    case 'bash':
      return readOnlyBash(input.command) ? 'allow' : 'ask'
    case 'other':
      return 'ask'
  }
}

export type PeerToolInput = {
  tool: 'read' | 'search' | 'edit' | 'write' | 'bash' | 'other'
  command?: string
}

function invokesQuirky(words: string[]): boolean {
  const [first] = words
  return first !== undefined && (first === 'quirky' || first.endsWith('/quirky'))
}

/**
 * Whether a peer session may run a tool call. Unlike a workflow there is no `ask`: a peer runs
 * unattended, so anything not provably read-only is denied. A peer never runs `quirky`, so it can
 * neither consult nor reach the host's other commands.
 */
export function peerToolDecision(input: PeerToolInput): 'allow' | 'deny' {
  switch (input.tool) {
    case 'read':
    case 'search':
      return 'allow'
    case 'bash': {
      const segments = input.command ? shellSegments(input.command) : null
      return segments !== null && readOnlyBash(input.command) && !segments.some(invokesQuirky)
        ? 'allow'
        : 'deny'
    }
    case 'edit':
    case 'write':
    case 'other':
      return 'deny'
  }
}

const UNQUOTED_CONTROL = new Set([';', '|', '&', '\n', '$', '`', '(', ')', '<', '>'])

/** Whether any shell control character sits outside single quotes. `$` and a backtick inside
 *  double quotes count too: the shell still expands them there. */
function hasUnquotedControl(command: string): boolean {
  let quote: "'" | '"' | null = null
  for (let i = 0; i < command.length; i += 1) {
    const ch = command.charAt(i)
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      }
    } else if (quote === '"') {
      if (ch === '\\') {
        i += 1
      } else if (ch === '"') {
        quote = null
      } else if (ch === '$' || ch === '`') {
        return true
      }
    } else if (ch === '\\') {
      i += 1
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (UNQUOTED_CONTROL.has(ch)) {
      return true
    }
  }
  return quote !== null
}

/** The one command shape a lead may run without the owner approving it: a lone `quirky consult`
 *  with no chaining, piping, redirection, expansion or subshell. */
export function isStandaloneQuirkyConsult(command: string): boolean {
  const segments = shellSegments(command)
  const [words] = segments ?? []
  return (
    segments !== null &&
    segments.length === 1 &&
    !hasUnquotedControl(command) &&
    words?.[0] === 'quirky' &&
    words[1] === 'consult'
  )
}
