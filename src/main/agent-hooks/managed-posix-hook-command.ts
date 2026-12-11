import { quotePosixShell } from '../../shared/shell-argument-quoting'
import { quoteStartupArg } from '../../shared/tui-agent-startup-shell'
import { ANTIGRAVITY_PRE_TOOL_USE_DECISION } from '../antigravity/hook-events'
import { buildCodexHookCommand } from '../codex/codex-hook-command-form'
import { POSIX_HOOK_STDIN_DRAIN_COMMAND } from './hook-stdin-contract'
import { wrapPosixHookCommand } from './posix-hook-command'
import {
  wrapRuntimeHomeHookCommand,
  wrapRuntimeHomePosixHookCommand
} from './runtime-home-hook-command'

const QUOTED_WORD = /^(?:'[^']*'|\\'|"'"|"\\\\")+$/
const DOUBLE_QUOTED_WORD = /"(?:[^"$`\\\r\n]|\\["\\])+"/
const SINGLE_QUOTED_WORD = /'(?:[^']|'\\'')*'/
const BARE_WORD = /^[A-Za-z0-9_./:@\\-]+$/
const GUARDED_PATH = new RegExp(
  `^if .*?\\[ -[frx] (${SINGLE_QUOTED_WORD.source}|${DOUBLE_QUOTED_WORD.source}|${BARE_WORD.source.slice(1, -1)}) \\]`
)
const ENV_INVOCATION =
  /; then (QUIRKY_(?:ANTIGRAVITY_EVENT|COPILOT_HOOK_EVENT|CURSOR_HOOK_RESPONSE))=('(?:[^']|'\\'')*') \/bin\/sh /

function unquotePosixWord(word: string): string | null {
  if (!QUOTED_WORD.test(word)) {
    return null
  }
  const pieces = /'([^']*)'|(\\'|"'"|"\\\\")/g
  const value = word.replace(
    pieces,
    (_, literal: string | undefined, escaped: string | undefined) =>
      literal ?? (escaped === '"\\\\"' ? '\\' : "'")
  )
  return word === quotePosixShell(value) || word === quoteStartupArg(value, 'posix') ? value : null
}

function readPathWord(word: string): string | null {
  if (word.startsWith("'")) {
    return unquotePosixWord(word)
  }
  if (word.startsWith('"') && DOUBLE_QUOTED_WORD.exec(word)?.[0] === word) {
    return word.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  return BARE_WORD.test(word) ? word : null
}

function isManagedScriptPath(path: string, names: readonly string[]): boolean {
  // A backslash in a POSIX filename is not a directory separator.
  const normalized = /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll('\\', '/') : path
  const name = /^(?:\/|[A-Za-z]:\/).*\/agent-hooks\/([^/]+)$/.exec(normalized)?.[1]
  return name !== undefined && names.includes(name)
}

function isKnownGuardedCommand(
  text: string,
  names: readonly string[],
  standardOnly: boolean
): boolean {
  const token = GUARDED_PATH.exec(text)?.[1]
  const path = token === undefined ? null : readPathWord(token)
  if (path === null || !isManagedScriptPath(path, names)) {
    return false
  }
  if (
    text === wrapPosixHookCommand(path) ||
    text === `if [ -x ${token} ]; then /bin/sh ${token}; fi` ||
    text === wrapPosixHookCommand(path, {}, { skipPaneGuard: true })
  ) {
    return true
  }
  if (standardOnly) {
    return false
  }
  if (
    text ===
      `if [ -f ${token} ] && [ -r ${token} ]; then /bin/sh ${token}; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi` ||
    text === wrapPosixHookCommand(path, {}, { fallbackStdout: '{}' })
  ) {
    return true
  }
  const assignment = ENV_INVOCATION.exec(text)
  const key = assignment?.[1]
  const value = assignment && unquotePosixWord(assignment[2])
  if (!key || value == null) {
    return false
  }
  switch (key) {
    case 'QUIRKY_COPILOT_HOOK_EVENT':
      return (
        names.includes('copilot-hook.sh') &&
        (text === wrapPosixHookCommand(path, { [key]: value }, { fallbackStdout: '{}' }) ||
          text === wrapPosixHookCommand(path, { [key]: value }))
      )
    case 'QUIRKY_CURSOR_HOOK_RESPONSE':
      return (
        names.includes('cursor-hook.sh') &&
        text === wrapPosixHookCommand(path, { [key]: value }, { fallbackStdout: value })
      )
    case 'QUIRKY_ANTIGRAVITY_EVENT':
      return (
        names.includes('antigravity-hook.sh') &&
        text ===
          wrapPosixHookCommand(
            path,
            { [key]: value },
            {
              stdinMayStayOpen: true,
              fallbackStdout: value === 'PreToolUse' ? ANTIGRAVITY_PRE_TOOL_USE_DECISION : undefined
            }
          )
      )
    default:
      return false
  }
}

/** Recognize complete launchers, not a token that merely appears inside another command. */
export function isOwnedManagedPosixHookCommand(
  text: string,
  names: readonly string[],
  forms: 'all' | 'standard' = 'all'
): boolean {
  if (forms === 'all') {
    const shellCommand = /^\/bin\/sh[ \t]+-c[ \t]+(.+)$/.exec(text)?.[1]
    if (shellCommand !== undefined) {
      const inner = unquotePosixWord(shellCommand)
      return inner !== null && isKnownGuardedCommand(inner, names, false)
    }
  }
  if (text.startsWith('if ') && isKnownGuardedCommand(text, names, forms === 'standard')) {
    return true
  }
  const runtimeScript =
    forms === 'all' && /^(?:if \[ -[nz] |: quirky-agent-hook-form=)/.test(text)
      ? /\/agent-hooks\/([A-Za-z0-9_-]+)\.sh"/.exec(text)?.[1]
      : undefined
  if (runtimeScript && names.includes(`${runtimeScript}.sh`)) {
    const path = `"\${HOME-}/.quirky/agent-hooks/${runtimeScript}.sh"`
    const legacyPath = `"$HOME/.quirky/agent-hooks/${runtimeScript}.sh"`
    return (
      text === wrapRuntimeHomePosixHookCommand(runtimeScript) ||
      text === wrapRuntimeHomeHookCommand(runtimeScript) ||
      text === wrapRuntimeHomeHookCommand(runtimeScript, { neutralJsonWhenMissing: true }) ||
      (runtimeScript === 'codex-hook' && text === buildCodexHookCommand('', 'darwin')) ||
      text === `if [ -n "\${HOME-}" ] && [ -f ${path} ]; then /bin/sh ${path}; fi` ||
      text ===
        `if [ -z "$HOME" ]; then :; else if [ -f ${legacyPath} ]; then /bin/sh ${legacyPath}; fi; fi`
    )
  }
  const path = readPathWord(text.replace(/^\/bin\/sh[ \t]+/, ''))
  return path !== null && isManagedScriptPath(path, names)
}
