import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  chmodSync,
  renameSync,
  unlinkSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentHookSource } from '../../shared/agent-hook-relay'
import { quotePosixShell } from '../../shared/shell-argument-quoting'
import { resolveHooksJsonWritePath } from './hook-config-write-path'
import { writeRollingFileBackup } from '../rolling-file-backup'
import { renameOverLockedTarget } from './locked-executable-rename'
import {
  getWindowsNativeHookAgent,
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME
} from './windows-native-hook-executable'
import { isSiblingAppHookCommand } from './sibling-app-hook-commands'
import { isOwnedManagedPosixHookCommand } from './managed-posix-hook-command'
import { isPlainObject } from './hooks-json-read'

export type HookCommandConfig = {
  type: 'command'
  command: string
  args?: string[]
  timeout?: number
  async?: boolean
  statusMessage?: string
  [key: string]: unknown
}

export type HookDefinition = {
  matcher?: string
  command?: string
  bash?: string
  powershell?: string
  hooks?: HookCommandConfig[]
  [key: string]: unknown
}

export type HooksConfig = {
  hooks?: Record<string, HookDefinition[]>
  [key: string]: unknown
}

// Why: host-level backstop timeout for status hooks, independent of the curl --max-time and Copilot's timeoutSec (#4633).
export const MANAGED_HOOK_TIMEOUT_SECONDS = 10
export const MANAGED_HOOK_TIMEOUT_MILLISECONDS = MANAGED_HOOK_TIMEOUT_SECONDS * 1000

// Nested command hook for the Claude-shaped `hooks: [...]` schema (Claude, Codex, Gemini, Droid, Grok, Command Code, Devin).
export function buildManagedCommandHook(
  command: string,
  timeout = MANAGED_HOOK_TIMEOUT_SECONDS
): HookCommandConfig {
  return { type: 'command', command, timeout }
}

// Direct command definition for schemas that put `command` on the definition itself (Cursor's top-level shape).
export function buildManagedCommandDefinition(command: string): HookDefinition {
  return { command, timeout: MANAGED_HOOK_TIMEOUT_SECONDS }
}

export {
  isPlainObject,
  readHooksJson,
  readHooksJsonWithRaw,
  type HooksJsonSnapshot
} from './hooks-json-read'

const WINDOWS_COMPAT_HOOK_COMMAND =
  /^(?:[A-Z]:\/|['"][A-Z]:\/|& '[A-Z]:\/|\$scriptPath = Join-Path \$env:USERPROFILE |if \(Test-Path -LiteralPath |<# quirky-agent-hook-form=\d+ #> if \(|(?:if defined QUIRKY_PANE_KEY )?(?:powershell|pwsh|cmd)(?:\.exe)? )/i

export function createManagedCommandMatcher(
  scriptFileName: string
): (command: string | undefined) => boolean {
  const scriptStem = scriptFileName.replace(/\.(?:cmd|ps1|sh)$/, '')
  const scriptNames = [scriptFileName, `${scriptStem}.cmd`, `${scriptStem}.ps1`, `${scriptStem}.sh`]
  const windowsNeedles = [`agent-hooks/${scriptStem}.cmd`, `agent-hooks/${scriptStem}.ps1`]
  const nativeHook = `agent-hooks/${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME} ${getWindowsNativeHookAgent(scriptFileName)} `
  return (command) => {
    if (typeof command !== 'string') {
      return false
    }
    const text = command.trim()
    const normalized = text.replaceAll('\\', '/')
    if (!text || isSiblingAppHookCommand(normalized)) {
      return false
    }
    if (isOwnedManagedPosixHookCommand(text, scriptNames)) {
      return true
    }
    // Retain the existing Windows launcher compatibility lane, not the POSIX substring fallback.
    if (!WINDOWS_COMPAT_HOOK_COMMAND.test(normalized)) {
      return false
    }
    if (text.startsWith("& '") && isOwnedManagedPosixHookCommand(text.slice(2), scriptNames)) {
      return true
    }
    const decoded = decodePowerShellEncodedCommand(text)?.replaceAll('\\', '/')
    if (decoded && isSiblingAppHookCommand(decoded)) {
      return false
    }
    return (
      windowsNeedles.some((needle) => normalized.includes(needle) || decoded?.includes(needle)) ||
      `${normalized} `.includes(nativeHook)
    )
  }
}

function decodePowerShellEncodedCommand(command: string): string | null {
  const match = command.match(/\s-EncodedCommand\s+(\S+)/i)
  if (!match) {
    return null
  }
  try {
    return Buffer.from(match[1], 'base64').toString('utf16le')
  } catch {
    return null
  }
}

// Why: prod/dev/parallel Quirky instances must write the same managed entry, not race between per-userData script paths.
export function getSharedManagedScriptPath(scriptFileName: string): string {
  return join(homedir(), '.quirky', 'agent-hooks', scriptFileName)
}

export { wrapPosixHookCommand } from './posix-hook-command'

export {
  wrapWindowsPowerShellEncodedCommand,
  WINDOWS_POWERSHELL_HOOK_SWITCHES
} from './windows-powershell-hook-launcher'

export {
  buildWindowsHookPowerShellCommand,
  isSafeUnicodeWindowsBatchHookPath,
  WINDOWS_CMD_SAFE_PATH,
  wrapWindowsHookCommand
} from './windows-hook-command'

/**
 * Extra form lines inserted before the final `payload@-` line (each should end with ` ^`).
 * Used by Grok to attach `grokHome` without fragile string replace on the shared template.
 */
export function buildWindowsAgentHookPostCommand(
  source: AgentHookSource,
  extraFormLines: readonly string[] = []
): string {
  // Why: PowerShell startup makes inline per-turn Codex hooks visibly slow, so mirror the POSIX curl path.
  // Why: fully-qualify curl so a repo-local curl.exe can't hijack hook payloads.
  return [
    `"%SystemRoot%\\System32\\curl.exe" -sS -X POST "http://127.0.0.1:%QUIRKY_AGENT_HOOK_PORT%/hook/${source}" ^`,
    '  --connect-timeout 0.5 --max-time 1.5 ^',
    '  -H "Content-Type: application/x-www-form-urlencoded" ^',
    '  -H "X-Quirky-Agent-Hook-Token: %QUIRKY_AGENT_HOOK_TOKEN%" ^',
    '  --data-urlencode "paneKey=%QUIRKY_PANE_KEY%" ^',
    '  --data-urlencode "tabId=%QUIRKY_TAB_ID%" ^',
    '  --data-urlencode "launchToken=%QUIRKY_AGENT_LAUNCH_TOKEN%" ^',
    '  --data-urlencode "worktreeId=%QUIRKY_WORKTREE_ID%" ^',
    '  --data-urlencode "env=%QUIRKY_AGENT_HOOK_ENV%" ^',
    '  --data-urlencode "version=%QUIRKY_AGENT_HOOK_VERSION%" ^',
    ...extraFormLines,
    '  --data-urlencode "payload@-" >nul 2>nul'
  ].join('\r\n')
}

// Why: PowerShell per-post costs ~300ms startup and mangles UTF-8 via code-page translation; curl.exe (Win10 1803+) avoids both.
export function buildWindowsAgentHookCurlPostCommand(source: AgentHookSource): string {
  return [
    '"%SystemRoot%\\System32\\curl.exe" -sS -X POST',
    `"http://127.0.0.1:%QUIRKY_AGENT_HOOK_PORT%/hook/${source}"`,
    '--connect-timeout 0.5 --max-time 1.5',
    '-H "Content-Type: application/x-www-form-urlencoded"',
    '-H "X-Quirky-Agent-Hook-Token: %QUIRKY_AGENT_HOOK_TOKEN%"',
    '--data-urlencode "paneKey=%QUIRKY_PANE_KEY%"',
    '--data-urlencode "tabId=%QUIRKY_TAB_ID%"',
    '--data-urlencode "launchToken=%QUIRKY_AGENT_LAUNCH_TOKEN%"',
    '--data-urlencode "worktreeId=%QUIRKY_WORKTREE_ID%"',
    '--data-urlencode "env=%QUIRKY_AGENT_HOOK_ENV%"',
    '--data-urlencode "version=%QUIRKY_AGENT_HOOK_VERSION%"',
    '--data-urlencode "payload@-"',
    '>nul 2>&1'
  ].join(' ')
}

export function removeManagedCommands(
  definitions: HookDefinition[],
  isManagedCommand: (command: string | undefined) => boolean
): HookDefinition[] {
  return definitions.flatMap((definition) => {
    // Why: the file is user-editable, so an entry may not be an object; keep it untouched.
    if (!isPlainObject(definition)) {
      return [definition]
    }
    const directCommandKeys = ['command', 'bash', 'powershell'] as const
    const directManagedKeys = directCommandKeys.filter(
      (key) => typeof definition[key] === 'string' && isManagedCommand(definition[key])
    )
    const hasNestedHooks = Array.isArray(definition.hooks)
    const hasManagedNestedHook =
      hasNestedHooks &&
      definition.hooks!.some((hook) => hookHasManagedCommand(hook, isManagedCommand))

    if (directManagedKeys.length === 0 && !hasManagedNestedHook) {
      return [definition]
    }

    const nextDefinition: HookDefinition = { ...definition }
    for (const key of directManagedKeys) {
      delete nextDefinition[key]
    }

    if (hasManagedNestedHook) {
      const filteredHooks = definition.hooks!.filter(
        (hook) => !hookHasManagedCommand(hook, isManagedCommand)
      )
      if (filteredHooks.length > 0) {
        nextDefinition.hooks = filteredHooks
      } else {
        delete nextDefinition.hooks
      }
    }

    const hasCommandAfterCleanup =
      directCommandKeys.some((key) => typeof nextDefinition[key] === 'string') ||
      (Array.isArray(nextDefinition.hooks) && nextDefinition.hooks.length > 0)
    if (!hasCommandAfterCleanup) {
      return []
    }

    return [nextDefinition]
  })
}

function hookHasManagedCommand(hook: HookCommandConfig, matches: (value?: string) => boolean) {
  if (!isPlainObject(hook) || typeof hook.command !== 'string') {
    return false
  }
  const { args } = hook
  if (args === undefined || (Array.isArray(args) && args.length === 0)) {
    return matches(hook.command)
  }
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
    return false
  }
  const executable = hook.command.replaceAll('\\', '/')
  if (executable === '/bin/sh' || executable === 'sh' || executable === 'bash') {
    if (args.length === 1 && args[0].startsWith('/')) {
      return matches(quotePosixShell(args[0]))
    }
    return args.length === 2 && args[0] === '-c' && matches(args[1])
  }
  // The retired exec-form registration used conhost --headless cmd.exe /d /c <script>.
  return (
    /^(?:[A-Z]:\/(?:[^/]+\/)+System32\/)?conhost\.exe$/i.test(executable) &&
    args.length === 5 &&
    args[0] === '--headless' &&
    /^(?:[A-Z]:\/(?:[^/]+\/)+System32\/)?cmd\.exe$/i.test(args[1].replaceAll('\\', '/')) &&
    args[2] === '/d' &&
    args[3] === '/c' &&
    matches(args[4])
  )
}

export function hookDefinitionHasManagedCommand(
  definition: HookDefinition,
  isManagedCommand: (command: string | undefined) => boolean
): boolean {
  return (
    isPlainObject(definition) &&
    ([definition.command, definition.bash, definition.powershell].some(
      (value) => typeof value === 'string' && isManagedCommand(value)
    ) ||
      (Array.isArray(definition.hooks) &&
        definition.hooks.some((hook) => hookHasManagedCommand(hook, isManagedCommand))))
  )
}

// Why: temp+rename so concurrent writers can't leave a torn script for an in-flight /bin/sh to source.
export function writeManagedScript(
  scriptPath: string,
  content: string | Buffer,
  options: { moveLockedTargetAside?: boolean } = {}
): void {
  const dir = dirname(scriptPath)
  mkdirSync(dir, { recursive: true })

  if (existsSync(scriptPath)) {
    try {
      if (readFileSync(scriptPath).equals(Buffer.from(content))) {
        if (process.platform !== 'win32') {
          chmodSync(scriptPath, 0o755)
        }
        return
      }
    } catch {
      // Fall through to the atomic write path.
    }
  }

  const tmpPath = join(dir, `.${Date.now()}-${randomUUID()}.tmp`)
  try {
    writeFileSync(tmpPath, content, 'utf-8')
    // Why: chmod before rename so the canonical path is never visible non-executable, else the POSIX guard skips the hook.
    if (process.platform !== 'win32') {
      chmodSync(tmpPath, 0o755)
    }
    renameOverLockedTarget(tmpPath, scriptPath, options.moveLockedTargetAside === true)
  } finally {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // best effort
      }
    }
  }
}

export function writeHooksJson(
  configPath: string,
  // Why: only used for the fallback serialization, so any JSON-shaped config qualifies —
  // ZCode nests its hook block under `hooks.events`, not Claude's `hooks.<Event>`.
  config: Record<string, unknown>,
  // Why: `serialized` lets a JSONC config (Devin) supply text edited in place, so the
  // atomic write + rolling backup below stay shared instead of being reimplemented.
  options?: { preserveMode?: boolean; defaultMode?: number; serialized?: string }
): void {
  const writePath = resolveHooksJsonWritePath(configPath)
  const dir = dirname(writePath)
  mkdirSync(dir, { recursive: true })

  // Why: temp+rename leaves the original untouched on a crash/disk-full mid-write.
  // Why randomUUID: avoids tmp-path collisions when two install() calls fire in the same millisecond.
  const tmpPath = join(dir, `.${Date.now()}-${randomUUID()}.tmp`)
  const serialized = options?.serialized ?? `${JSON.stringify(config, null, 2)}\n`
  // Why preserve by default: a rewrite must not widen an owner-only config (settings.json can
  // hold API keys) to the process umask, which on SSH hosts is the login's (#31125).
  const existingMode =
    options?.preserveMode !== false && existsSync(writePath)
      ? statSync(writePath).mode & 0o777
      : options?.defaultMode

  // Why: skip the write (and therefore the .bak rotation) when the on-disk
  // content is already identical. Without this, every install() rewrites the
  // file and rolls the backup forward, which can silently destroy the last
  // recoverable copy if install() is called repeatedly (e.g. on app start).
  if (existsSync(writePath)) {
    try {
      if (readFileSync(writePath, 'utf-8') === serialized) {
        return
      }
    } catch {
      // Fall through to the normal write path; a read error isn't worth failing the install for.
    }
  }

  try {
    // Why not on Windows: a read-only config's mode would make the temp file undeletable on failure.
    const tmpMode = process.platform === 'win32' ? undefined : existingMode
    writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: tmpMode, flag: 'wx' })
    if (existingMode !== undefined && process.platform !== 'win32') {
      // Preserve requested permissions even with a stricter process umask.
      chmodSync(tmpPath, existingMode)
    }
    // Why: single rolling backup — one file, no accumulation in ~/.claude.
    // Protects against a merge-logic bug producing bad JSON; the original is
    // always recoverable from <configPath>.bak until the next write.
    if (existsSync(writePath)) {
      writeRollingFileBackup(writePath, `${writePath}.bak`)
    }
    renameSync(tmpPath, writePath)
  } finally {
    // Clean up temp file if rename failed.
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // best effort
      }
    }
  }
}
