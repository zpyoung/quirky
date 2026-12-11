#!/usr/bin/env node

/**
 * PreToolUse guard that keeps broad vitest runs off this machine.
 *
 * Reads a Bash tool call on stdin and denies it when it would start vitest
 * locally, except for the one form AGENTS.md documents: a single test file,
 *   QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>
 * Anything broader runs on GitHub Actions. The blocked script names are read
 * from package.json rather than hardcoded, so a renamed or newly added vitest
 * script is covered without editing this file.
 *
 * Set QUIRKY_ALLOW_LOCAL_TESTS=1 in the environment (settings.local.json or your
 * shell) to disable the guard entirely.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

const PROJECT_DIR = path.resolve(import.meta.dirname, '../..')
const OVERRIDE_ENV = 'QUIRKY_ALLOW_LOCAL_TESTS'

/** Wrappers that delegate to the real command rather than being one. */
const TRANSPARENT_WRAPPERS = new Set([
  'command',
  'env',
  'exec',
  'ionice',
  'nice',
  'nohup',
  'stdbuf',
  'sudo',
  'time',
  'xargs'
])

/** Wrapper flags that consume the next token, which is otherwise read as the command. */
const WRAPPER_VALUE_FLAGS = new Map([
  ['env', new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['ionice', new Set(['-c', '-n', '-p', '-P', '-u'])],
  ['stdbuf', new Set(['-i', '-o', '-e', '--input', '--output', '--error'])],
  ['sudo', new Set(['-u', '--user', '-g', '--group', '-C', '-p', '-D', '--chdir'])],
  ['xargs', new Set(['-n', '-I', '-P', '-d', '-a', '-E', '-s', '-L'])]
])

/** Shell words that open a compound command; the command they introduce follows them. */
const SHELL_KEYWORDS = new Set([
  '!',
  '{',
  '}',
  'do',
  'elif',
  'else',
  'if',
  'then',
  'until',
  'while'
])

const DOCUMENTED_SINGLE_FILE_PREFIX = [
  `${OVERRIDE_ENV}=1`,
  'pnpm',
  'exec',
  'vitest',
  'run',
  '--config',
  'config/vitest.config.ts'
]
const TEST_FILE_RE = /^[^-*?[\]{}$`][^*?[\]{}$`]*\.(test|spec)\.[cm]?[jt]sx?$/

const PACKAGE_MANAGERS = new Set(['bun', 'npm', 'pnpm', 'yarn'])
const RUNNER_SUBCOMMANDS = new Set(['dlx', 'exec', 'run', 'run-script', 'x'])
const DIRECT_RUNNERS = new Set(['bunx', 'npx', 'pnpx'])

main()

function main() {
  if (process.env[OVERRIDE_ENV] === '1') {
    process.exit(0)
  }

  const payload = readPayload()
  const command = payload?.tool_input?.command
  if (typeof command !== 'string' || command.trim() === '') {
    process.exit(0)
  }

  const offence = findLocalVitestRun(command)
  if (!offence) {
    process.exit(0)
  }

  deny(offence)
}

function readPayload() {
  try {
    return JSON.parse(readFileSync(0, 'utf8'))
  } catch {
    return null
  }
}

/** Script names in package.json whose body starts vitest. */
function vitestScriptNames() {
  try {
    const manifest = JSON.parse(readFileSync(path.join(PROJECT_DIR, 'package.json'), 'utf8'))
    return new Set(
      Object.entries(manifest.scripts ?? {})
        .filter(([, body]) => typeof body === 'string' && /(^|[\s/])vitest\b/.test(body))
        .map(([name]) => name)
    )
  } catch {
    return new Set(['test'])
  }
}

function findLocalVitestRun(command) {
  const scripts = vitestScriptNames()
  for (const segment of splitSegments(command)) {
    const offence = inspectSegment(segment, scripts)
    if (offence) {
      return offence
    }
  }
  return null
}

/**
 * Splits on shell operators, subshell parentheses and backticks while ignoring
 * ones inside quotes, so a quoted `--reporter="a;b"` cannot manufacture a
 * segment boundary. The `&` of a `2>&1` or `&>` redirection is not a boundary.
 */
const HERE_DOC = /<<(-)?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|([A-Za-z0-9_]+))(?=[\s;&|()<>]|$)/y

function skipHereDocBodies(command, offset, hereDocs, segments) {
  for (const [op, stripTabs, singleQuoted, doubleQuoted, unquoted] of hereDocs) {
    const delimiter = singleQuoted ?? doubleQuoted ?? unquoted
    for (;;) {
      const newline = command.indexOf('\n', offset)
      const end = newline === -1 ? command.length : newline
      const line = command.slice(offset, end)
      offset = end + 1
      if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) {
        break
      }
      // An unquoted delimiter still permits command substitutions in the body.
      if (unquoted && (line.includes('$(') || line.includes('`'))) {
        segments.push(...splitSegments(line))
      }
      if (newline === -1) {
        return offset
      }
    }
  }
  return offset
}

function splitSegments(command) {
  const segments = []
  const hereDocs = []
  let current = ''
  let quote = null
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]
    if (character === '\\' && quote !== "'" && index + 1 < command.length) {
      current += character + command[++index]
      continue
    }
    if (quote) {
      if (character === quote) {
        quote = null
      }
      current += character
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
      current += character
      continue
    }
    if (character === '<' && command[index - 1] !== '<') {
      HERE_DOC.lastIndex = index
      const match = HERE_DOC.exec(command)
      if (match) {
        current += match[0]
        hereDocs.push(match)
        index = HERE_DOC.lastIndex - 1
        continue
      }
    }
    if (
      character === '&' &&
      (command[index - 1] === '>' || command[index + 1] === '>') &&
      command[index + 1] !== '&'
    ) {
      current += character
      continue
    }
    if (
      character === ';' ||
      character === '\n' ||
      character === '&' ||
      character === '|' ||
      character === '(' ||
      character === ')' ||
      character === '`'
    ) {
      segments.push(current)
      current = ''
      if (character === '\n' && hereDocs.length > 0) {
        index = skipHereDocBodies(command, index + 1, hereDocs, segments) - 1
        hereDocs.length = 0
      }
      continue
    }
    current += character
  }
  segments.push(current)
  return segments.map((segment) => segment.trim()).filter(Boolean)
}

/** The single-file run AGENTS.md documents, optionally with `2>&1`, and nothing broader. */
function isDocumentedSingleFileRun(tokens) {
  const prefix = DOCUMENTED_SINGLE_FILE_PREFIX
  const rest = tokens.slice(prefix.length)
  return (
    prefix.every((token, index) => tokens[index] === token) &&
    (rest.length === 1 || (rest.length === 2 && rest[1] === '2>&1')) &&
    TEST_FILE_RE.test(rest[0])
  )
}

function inspectSegment(segment, scripts) {
  const tokens = stripLeadingKeywords(tokenize(segment))
  if (isDocumentedSingleFileRun(tokens)) {
    return null
  }
  const inlineOverride = tokens.find((token) => token.startsWith(`${OVERRIDE_ENV}=`))
  const words = stripLeadingAssignments(tokens)
  if (words.length === 0) {
    return null
  }

  const head = unwrap(words)
  if (head.length === 0) {
    return null
  }

  const name = path.basename(head[0])

  if (name === 'vitest') {
    return { reason: 'invokes the vitest binary directly', segment, inlineOverride }
  }

  if (
    DIRECT_RUNNERS.has(name) &&
    head.slice(1).some((token) => path.basename(token) === 'vitest')
  ) {
    return { reason: `runs vitest through ${name}`, segment, inlineOverride }
  }

  if (PACKAGE_MANAGERS.has(name)) {
    const rest = head.slice(1).filter((token) => !RUNNER_SUBCOMMANDS.has(token))
    if (rest.some((token) => path.basename(token) === 'vitest')) {
      return { reason: `runs vitest through ${name}`, segment, inlineOverride }
    }
    const script = rest.find((token) => scripts.has(token))
    if (script) {
      return { reason: `runs the "${script}" script, which starts vitest`, segment, inlineOverride }
    }
  }

  return null
}

function tokenize(segment) {
  return segment.split(/\s+/).filter(Boolean)
}

function stripLeadingKeywords(tokens) {
  let index = 0
  while (index < tokens.length && SHELL_KEYWORDS.has(tokens[index])) {
    index += 1
  }
  return tokens.slice(index)
}

function stripLeadingAssignments(tokens) {
  let index = 0
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) {
    index += 1
  }
  return tokens.slice(index)
}

/** Drops a wrapper's own flags, consuming the operand of any flag that takes one. */
function dropFlags(tokens, valueFlags) {
  let index = 0
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const flag = tokens[index]
    if (flag === '--') {
      index += 1
      break
    }
    index += 1
    if (valueFlags?.has(flag) && !flag.includes('=')) {
      index += 1
    }
  }
  return tokens.slice(index)
}

/** Peels wrappers like `sudo`/`env`/`time` until the real command is in front. */
function unwrap(words) {
  let current = words
  for (let depth = 0; depth < 8; depth += 1) {
    const name = path.basename(current[0] ?? '')
    if (!TRANSPARENT_WRAPPERS.has(name)) {
      return current
    }
    const rest = stripLeadingAssignments(dropFlags(current.slice(1), WRAPPER_VALUE_FLAGS.get(name)))
    if (rest.length === 0) {
      return current
    }
    current = rest
  }
  return current
}

function deny(offence) {
  const lines = [
    `This command ${offence.reason}. On this machine, run one test file at a time, exactly as AGENTS.md documents:`,
    '',
    `  ${DOCUMENTED_SINGLE_FILE_PREFIX.join(' ')} <file>`,
    '',
    'Run it as its own command (piping its output is fine). Loops, globs, directories,',
    'extra flags and the package.json test scripts are refused; the full suite runs on',
    'GitHub Actions once the PR is marked ready.'
  ]

  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: lines.join('\n')
      }
    })}\n`
  )
  process.exit(0)
}
