import { posix } from 'node:path'

export const BRAINSTORM_READ_ONLY_DENY_REASON = 'Brainstorm is read-only until hand-off'

export type BrainstormToolInput = {
  tool: 'edit' | 'write' | 'bash' | 'other'
  path?: string
  command?: string
  /** The only place an agent may write during a read-only brainstorm. */
  scratchDir: string
  /** Host-owned: the agent reaches it only through `quirky brainstorm`, never by writing. */
  sessionFolder: string
}

export type BrainstormToolVerdict = 'allow' | 'deny' | 'ask'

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
const QUIRKY_READ_GROUPS = new Set(['brainstorm', 'skills', 'view'])
const FIND_WRITING_ACTIONS = /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/
const SED_WRITING_COMMAND = /(^|[\d$/};!\s'"])[wWe](\s|$|['"\\])/
const SHELL_UNSAFE = /\$\(|`|>|<\(|<<|(?<!&)&(?!&)/
const COMMAND_SEPARATOR = /&&|\|\||;|\||\n/

function insideScratchDir(path: string | undefined, scratchDir: string): boolean {
  if (!path || !posix.isAbsolute(path) || !posix.isAbsolute(scratchDir)) {
    return false
  }
  const relative = posix.relative(posix.normalize(scratchDir), posix.normalize(path))
  return relative !== '..' && !relative.startsWith('../') && !posix.isAbsolute(relative)
}

function readOnlySegment(segment: string): boolean {
  const words = segment.trim().split(/\s+/)
  const [first, second] = words
  if (!first) {
    return true
  }
  if (first === 'quirky') {
    return second !== undefined && QUIRKY_READ_GROUPS.has(second)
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
    const script = words.slice(1).filter((word) => !/^-[a-zA-Z-]/.test(word))
    return (
      flags.length > 0 &&
      flags.every((flag) => flag === '-n') &&
      !SED_WRITING_COMMAND.test(script.join(' '))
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

function readOnlyBash(command: string | undefined): boolean {
  if (!command || SHELL_UNSAFE.test(command)) {
    return false
  }
  const segments = command.split(COMMAND_SEPARATOR).filter((segment) => segment.trim() !== '')
  return segments.length > 0 && segments.every(readOnlySegment)
}

/**
 * Whether the agent may run a tool call while a brainstorm is read-only. `deny` is final (the
 * agent is told why); `ask` falls through to the agent's own approval path, so the owner can still
 * allow what the policy cannot prove harmless.
 */
export function brainstormToolDecision(input: BrainstormToolInput): BrainstormToolVerdict {
  switch (input.tool) {
    case 'edit':
    case 'write':
      return insideScratchDir(input.path, input.scratchDir) ? 'allow' : 'deny'
    case 'bash':
      return readOnlyBash(input.command) ? 'allow' : 'ask'
    case 'other':
      return 'ask'
  }
}
