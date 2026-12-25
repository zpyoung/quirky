import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { ActionRulePattern } from '../../shared/avatar/avatar-types'

/** What an approval request asks to run, as the host read it from the request. */
export type ApprovalRequestFacts = {
  /** The structured tool name, or null when the request doesn't state it. */
  toolName: string | null
  /** The shell command the request would run, verbatim, or null for a tool that runs none. */
  command: string | null
  /** The file the request would touch, or null. */
  filePath: string | null
}

export type CommandPattern = Pick<ActionRulePattern, 'kind' | 'value'>

/** Where a rule applies: file tools match only inside its worktree. Null means unknown. */
export type PatternScope = { worktreePath: string | null }

/** Argv prefixes of commands that only read; they don't make an approval hold. */
export const AVATAR_READ_ONLY_COMMANDS: readonly (readonly string[])[] = [
  ['git', 'status'],
  ['git', 'log'],
  ['git', 'diff'],
  ['git', 'show'],
  ['git', 'branch', '--list'],
  ['ls'],
  ['cat'],
  ['head'],
  ['tail'],
  ['wc'],
  ['rg'],
  ['grep'],
  ['find'],
  ['pwd']
]

/** Tools that only read, by the exact name the request states. */
export const AVATAR_READ_ONLY_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob', 'LS']

const FILE_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'Edit',
  'MultiEdit',
  'Write',
  'NotebookEdit'
])

// a tool pattern for a shell would approve every command it runs
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'bash', 'shell', 'Shell', 'sh'])

const COMPOUND_COMMAND = /;|&&|\|\||\||\$\(|`|<|>|\n|\r|&/

// flags that make an otherwise read-only command write a file or run another program
const FORBIDDEN_READ_ONLY_ARGS: readonly RegExp[] = [
  /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/,
  /^--output(=|$)/,
  /^--pre(=|$)/,
  /^--ext-diff$/,
  /^--exec(=|$)/
]

/**
 * Splits a command into argv, or `{compound: true}` when it chains, pipes, redirects, substitutes
 * or can't be read as plain words. A compound command never matches a pattern.
 */
export function parseApprovedCommand(input: string): { argv: string[] } | { compound: true } {
  if (COMPOUND_COMMAND.test(input)) {
    return { compound: true }
  }
  const argv: string[] = []
  let current = ''
  let started = false
  let quote: '"' | "'" | null = null
  for (const char of input) {
    if (quote !== null) {
      if (char === quote) {
        quote = null
      } else {
        current += char
      }
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (char === ' ' || char === '\t') {
      if (started) {
        argv.push(current)
        current = ''
        started = false
      }
    } else if (char === '\\' || char === '(' || char === ')') {
      // zsh runs what unquoted `=(…)` and `*(e:…:)` hold
      return { compound: true }
    } else {
      current += char
      started = true
    }
  }
  if (quote !== null) {
    return { compound: true }
  }
  if (started) {
    argv.push(current)
  }
  return argv.length === 0 ? { compound: true } : { argv }
}

function hasPrefix(argv: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= argv.length && prefix.every((token, index) => argv[index] === token)
}

/** True when the command is one of `AVATAR_READ_ONLY_COMMANDS` and carries no write or exec flag. */
export function isReadOnlyCommand(input: string): boolean {
  const parsed = parseApprovedCommand(input)
  if ('compound' in parsed) {
    return false
  }
  return (
    AVATAR_READ_ONLY_COMMANDS.some((prefix) => hasPrefix(parsed.argv, prefix)) &&
    !parsed.argv.some((arg) => FORBIDDEN_READ_ONLY_ARGS.some((forbidden) => forbidden.test(arg)))
  )
}

function insideDirectory(file: string, directory: string): boolean {
  const root = path.resolve(directory)
  const resolved = path.resolve(root, file)
  return resolved === root || resolved.startsWith(`${root}${path.sep}`)
}

/**
 * True when the request is covered by the pattern. A command pattern matches when its argv is a
 * token-for-token prefix of the request's argv; wrappers such as `env` or `sh -c` are not
 * unwrapped, so they don't match a bare pattern. A tool pattern matches the tool name exactly,
 * and a file tool must also touch a file inside the scope's worktree.
 */
export function matchesPattern(
  pattern: CommandPattern,
  request: ApprovalRequestFacts,
  scope: PatternScope = { worktreePath: null }
): boolean {
  if (pattern.kind === 'command') {
    if (request.command === null) {
      return false
    }
    const wanted = parseApprovedCommand(pattern.value)
    const actual = parseApprovedCommand(request.command)
    return 'argv' in wanted && 'argv' in actual && hasPrefix(actual.argv, wanted.argv)
  }
  if (request.toolName === null || request.toolName !== pattern.value) {
    return false
  }
  if (SHELL_TOOLS.has(pattern.value)) {
    return false
  }
  if (!FILE_TOOLS.has(pattern.value)) {
    return true
  }
  return (
    scope.worktreePath !== null &&
    request.filePath !== null &&
    insideDirectory(request.filePath, scope.worktreePath)
  )
}

const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(['npm', 'pnpm', 'yarn', 'bun'])

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function packageScriptName(argv: readonly string[]): string | null {
  if (!PACKAGE_MANAGERS.has(argv[0] ?? '') || argv.length < 2) {
    return null
  }
  return argv[1] === 'run' ? (argv[2] ?? null) : argv[1]
}

const PACKAGE_JSON = z.looseObject({ scripts: z.record(z.string(), z.unknown()).optional() })

function packageScriptSource(worktreePath: string, name: string): string | null {
  const text = readText(path.join(worktreePath, 'package.json'))
  if (text === null) {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const scripts = PACKAGE_JSON.safeParse(raw).data?.scripts
  const pick = (key: string): string | null => {
    const value = scripts?.[key]
    return typeof value === 'string' ? value : null
  }
  const main = pick(name)
  if (main === null) {
    return null
  }
  const parts = [`${name}: ${main}`]
  for (const hook of [`pre${name}`, `post${name}`]) {
    const value = pick(hook)
    if (value !== null) {
      parts.push(`${hook}: ${value}`)
    }
  }
  return parts.join('\n')
}

/**
 * The repo-defined code a command runs, with its sha256: the `package.json` script of an
 * `npm`, `pnpm`, `yarn` or `bun` command (and its pre and post hooks), the Makefile of `make`, or
 * the file of a repo-relative executable. Null when the command runs no repo code, or when that
 * code can't be read.
 */
export function scriptDigest(
  worktreePath: string,
  argv: readonly string[]
): { digest: string; source: string } | null {
  const script = packageScriptName(argv)
  let source: string | null = null
  if (script !== null) {
    source = packageScriptSource(worktreePath, script)
  } else if (argv[0] === 'make') {
    source = readText(path.join(worktreePath, 'Makefile'))
  } else if (argv[0] !== undefined && (argv[0].startsWith('./') || argv[0].includes('/'))) {
    const file = path.resolve(worktreePath, argv[0])
    source =
      insideDirectory(file, worktreePath) && !path.isAbsolute(argv[0]) ? readText(file) : null
  }
  return source === null ? null : { digest: sha256(source), source }
}

/** The digest of the script a command pattern's value runs in a worktree, or null for none. */
export function patternScriptDigest(
  worktreePath: string,
  pattern: CommandPattern
): { digest: string; source: string } | null {
  if (pattern.kind !== 'command') {
    return null
  }
  const parsed = parseApprovedCommand(pattern.value)
  return 'argv' in parsed ? scriptDigest(worktreePath, parsed.argv) : null
}
