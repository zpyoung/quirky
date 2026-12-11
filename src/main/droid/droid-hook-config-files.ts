import { join } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import type { SFTPWrapper } from 'ssh2'
import {
  buildManagedCommandHook,
  MANAGED_HOOK_TIMEOUT_SECONDS
} from '../agent-hooks/installer-utils'
import { isOwnedManagedPosixHookCommand } from '../agent-hooks/managed-posix-hook-command'
import { isSiblingAppHookCommand } from '../agent-hooks/sibling-app-hook-commands'
import {
  isPlainObject,
  parseHooksJsonText,
  readHooksJsonWithRaw,
  type HooksJsonSnapshot
} from '../agent-hooks/hooks-json-read'
import { readTextFileRemote } from '../agent-hooks/installer-utils-remote'

// SessionStart clears prompt/tool caches on resume before the next user prompt.
export const DROID_EVENTS = [
  { eventName: 'SessionStart', definition: {} },
  { eventName: 'UserPromptSubmit', definition: {} },
  { eventName: 'Stop', definition: {} },
  // SubagentStop reports mission progress; the listener must not treat it as parent completion.
  { eventName: 'SubagentStop', definition: {} },
  { eventName: 'PreToolUse', definition: { matcher: '*' } },
  { eventName: 'PostToolUse', definition: { matcher: '*' } },
  // Approval prompts are emitted at PermissionRequest, including low-impact Edit approvals that have no riskLevel marker on PreToolUse.
  { eventName: 'PermissionRequest', definition: { matcher: '*' } },
  { eventName: 'Notification', definition: {} }
] as const

/** Droid's hook map: hooks.json holds it at the top level, settings.json under its `hooks` key. */
export type DroidHookEvents = Record<string, unknown>

/** Quirky rewrites only plain-JSON files, so a JSONC or unreadable file is never clobbered. */
export type DroidHooksFile = {
  path: string
  events: DroidHookEvents
  editable: boolean
  /** Exact raw bytes this snapshot was parsed from, or null when absent/unreadable. */
  raw: string | null
}

const DROID_HOOK_SCRIPT_NAMES = ['droid-hook.sh', 'droid-hook.cmd', 'droid-hook.ps1'] as const

function isManagedDroidHandler(
  hook: unknown,
  managedCommand: string,
  includeLegacy: boolean
): boolean {
  if (
    !isPlainObject(hook) ||
    hook.type !== 'command' ||
    typeof hook.command !== 'string' ||
    (Object.hasOwn(hook, 'timeout') && hook.timeout !== MANAGED_HOOK_TIMEOUT_SECONDS) ||
    Object.keys(hook).some((key) => key !== 'type' && key !== 'command' && key !== 'timeout')
  ) {
    return false
  }
  return (
    hook.command === managedCommand ||
    (includeLegacy &&
      !isSiblingAppHookCommand(hook.command.replaceAll('\\', '/')) &&
      isOwnedManagedPosixHookCommand(hook.command.trim(), DROID_HOOK_SCRIPT_NAMES, 'standard'))
  )
}

export function hasManagedDroidHookEvent(
  definitions: unknown,
  managedCommand: string,
  includeLegacy: boolean
): boolean {
  return (
    Array.isArray(definitions) &&
    definitions.some(
      (definition) =>
        isPlainObject(definition) &&
        Array.isArray(definition.hooks) &&
        definition.hooks.some((hook) => isManagedDroidHandler(hook, managedCommand, includeLegacy))
    )
  )
}

function removeManagedDroidHandlers(definition: unknown, managedCommand: string): unknown[] {
  if (!isPlainObject(definition) || !Array.isArray(definition.hooks)) {
    return [definition]
  }
  const hooks = definition.hooks.filter(
    (hook) => !isManagedDroidHandler(hook, managedCommand, true)
  )
  if (hooks.length === definition.hooks.length) {
    return [definition]
  }
  // A user-authored group may still carry routing or other data even after its last handler goes.
  const isGeneratedGroup = Object.keys(definition).every(
    (key) => key === 'hooks' || (key === 'matcher' && definition.matcher === '*')
  )
  return hooks.length > 0 || !isGeneratedGroup ? [{ ...definition, hooks }] : []
}

/**
 * Strips Quirky's entries from every event, then adds them back on install. Null means no change.
 *
 * A hooks-file event replaces the same settings.json event in Droid, so Quirky joins the hooks file
 * only for events it already defines (a new key would hide the user's settings.json hooks), and an
 * event emptied there stays `[]` so it keeps hiding what it hid before.
 */
export function nextDroidHookEvents(
  events: unknown,
  managedCommand: string,
  install: boolean,
  file: 'settings' | 'hooks'
): DroidHookEvents | null {
  if (!isPlainObject(events) && !install) {
    return null
  }
  const current: DroidHookEvents = isPlainObject(events) ? events : {}
  const next: DroidHookEvents = { ...current }
  for (const [eventName, definitions] of Object.entries(current)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = definitions.flatMap((definition) =>
      removeManagedDroidHandlers(definition, managedCommand)
    )
    if (file === 'settings' && cleaned.length === 0 && definitions.length > 0) {
      delete next[eventName]
    } else {
      next[eventName] = cleaned
    }
  }
  if (install) {
    for (const event of DROID_EVENTS) {
      if (file === 'hooks' && !Array.isArray(current[event.eventName])) {
        continue
      }
      const kept = next[event.eventName]
      const definition = { ...event.definition, hooks: [buildManagedCommandHook(managedCommand)] }
      next[event.eventName] = [...(Array.isArray(kept) ? kept : []), definition]
    }
  }
  return JSON.stringify(next) === JSON.stringify(events) ? null : next
}

export function hasManagedDroidHooks(events: unknown, managedCommand: string): boolean {
  if (!isPlainObject(events)) {
    return false
  }
  return Object.values(events).some((definitions) =>
    hasManagedDroidHookEvent(definitions, managedCommand, true)
  )
}

// Droid parses the hooks file as JSONC and ignores it on any parse error or read failure.
function parseDroidHooksFile(path: string, raw: string | null): DroidHooksFile {
  const json = raw === null ? null : parseHooksJsonText(raw)
  if (json) {
    return { path, events: json, editable: true, raw }
  }
  const errors: ParseError[] = []
  const parsed: unknown = raw === null ? undefined : parseJsonc(raw.replace(/^\uFEFF/, ''), errors)
  return {
    path,
    events: errors.length === 0 && isPlainObject(parsed) ? parsed : {},
    editable: false,
    raw
  }
}

function isAbsent(snapshot: HooksJsonSnapshot): boolean {
  return snapshot.raw === null && snapshot.config !== null
}

// Droid reads the legacy hooks/hooks.json only while hooks.json is absent, so Quirky edits whichever
// one Droid loads.
export function readDroidHooksFile(factoryDir: string): DroidHooksFile {
  const path = join(factoryDir, 'hooks.json')
  const current = readHooksJsonWithRaw(path)
  if (!isAbsent(current)) {
    return parseDroidHooksFile(path, current.raw)
  }
  const legacyPath = join(factoryDir, 'hooks', 'hooks.json')
  const legacy = readHooksJsonWithRaw(legacyPath)
  return isAbsent(legacy)
    ? { path, events: {}, editable: true, raw: null }
    : parseDroidHooksFile(legacyPath, legacy.raw)
}

// Null means the file is absent. Like a local read failure, an unreadable file is left untouched.
async function readRemoteHooksFile(
  sftp: SFTPWrapper,
  path: string
): Promise<DroidHooksFile | null> {
  try {
    const body = await readTextFileRemote(sftp, path)
    return body === null ? null : parseDroidHooksFile(path, body)
  } catch {
    return parseDroidHooksFile(path, null)
  }
}

export async function readDroidHooksFileRemote(
  sftp: SFTPWrapper,
  factoryDir: string
): Promise<DroidHooksFile> {
  const path = `${factoryDir}/hooks.json`
  return (
    (await readRemoteHooksFile(sftp, path)) ??
    (await readRemoteHooksFile(sftp, `${factoryDir}/hooks/hooks.json`)) ?? {
      path,
      events: {},
      editable: true,
      raw: null
    }
  )
}
