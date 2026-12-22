import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import {
  buildManagedCommandHook,
  createManagedCommandMatcher,
  getSharedManagedScriptPath,
  isPlainObject,
  MANAGED_HOOK_TIMEOUT_SECONDS,
  removeManagedCommands,
  type HookCommandConfig,
  type HookDefinition,
  type HooksConfig
} from '../agent-hooks/installer-utils'
import {
  wrapRuntimeHomeHookCommand,
  wrapRuntimeHomePosixHookCommand
} from '../agent-hooks/runtime-home-hook-command'
import type { ClaudeManagedHookPlan } from './claude-managed-hook-events'
import { CLAUDE_HOOK_PARENT_CAPTURE } from '../agent-hooks/hook-process-capture'
import { CLAUDE_PERMISSION_HOOK_TIMEOUT_SECONDS } from '../agent-hooks/server/claude-permission-hook-hold'

export type ClaudeCompatibleHookSettings = {
  configDirName: '.claude' | '.openclaude' | '.qoder' | '.qoder-cn' | '.qwen' | '.codebuddy'
  scriptBaseName:
    | 'claude-hook'
    | 'openclaude-hook'
    | 'qoder-hook'
    | 'qoder-cn-hook'
    | 'qwen-code-hook'
    | 'codebuddy-hook'
  /** For agents whose CLI relocates its global settings away from ~/<configDirName>. */
  defaultConfigDir?: () => string
}

export const CLAUDE_HOOK_SETTINGS: ClaudeCompatibleHookSettings = {
  configDirName: '.claude',
  scriptBaseName: 'claude-hook'
}

export const OPENCLAUDE_HOOK_SETTINGS: ClaudeCompatibleHookSettings = {
  configDirName: '.openclaude',
  scriptBaseName: 'openclaude-hook'
}

export function getConfigPath(settings = CLAUDE_HOOK_SETTINGS, configDir?: string): string {
  return join(
    configDir ?? settings.defaultConfigDir?.() ?? join(homedir(), settings.configDirName),
    'settings.json'
  )
}

export function getStatusLineScriptBaseName(settings = CLAUDE_HOOK_SETTINGS): string {
  return settings.scriptBaseName.replace(/-hook$/, '-statusline')
}

export function getStatusLineScriptFileName(settings = CLAUDE_HOOK_SETTINGS): string {
  return `${getStatusLineScriptBaseName(settings)}.sh`
}

export function getStatusLineScriptPath(settings = CLAUDE_HOOK_SETTINGS): string {
  return getSharedManagedScriptPath(getStatusLineScriptFileName(settings))
}

export function getManagedScriptFileName(settings = CLAUDE_HOOK_SETTINGS): string {
  return `${settings.scriptBaseName}.sh`
}

export function getManagedScriptPath(settings = CLAUDE_HOOK_SETTINGS): string {
  return getSharedManagedScriptPath(getManagedScriptFileName(settings))
}

export function getRemoteConfigPath(remoteHome: string, settings = CLAUDE_HOOK_SETTINGS): string {
  return `${remoteHome.replace(/\/$/, '')}/${settings.configDirName}/settings.json`
}

function getScriptBaseName(scriptPath: string): string {
  const scriptFileName = basename(scriptPath)
  const extension = extname(scriptFileName)
  return extension ? scriptFileName.slice(0, -extension.length) : scriptFileName
}

export function getManagedCommand(
  scriptPath: string,
  options: { neutralJsonWhenMissing?: boolean } = {}
): string {
  return wrapRuntimeHomeHookCommand(getScriptBaseName(scriptPath), options)
}

export function getManagedEventHook(eventName: string, scriptPath: string): HookCommandConfig {
  return buildManagedCommandHook(getRemoteManagedEventCommand(eventName, scriptPath))
}

export const CLAUDE_WORKER_APPROVAL_SCRIPT = 'claude-worker-approval.sh'

export function getClaudeWorkerApprovalHook(): HookCommandConfig {
  return {
    type: 'command',
    command: CLAUDE_HOOK_PARENT_CAPTURE + getRemoteManagedCommand(CLAUDE_WORKER_APPROVAL_SCRIPT),
    timeout: CLAUDE_PERMISSION_HOOK_TIMEOUT_SECONDS
  }
}

export function nonBlockingClaudePermissionHook(hook: HookCommandConfig): HookCommandConfig {
  return { ...hook, async: true, timeout: MANAGED_HOOK_TIMEOUT_SECONDS }
}

// Claude adds the full PostCompact command to the model's context after compaction.
export function getRemoteManagedEventCommand(eventName: string, scriptPath: string): string {
  return eventName === 'PostCompact'
    ? wrapRuntimeHomePosixHookCommand(getScriptBaseName(scriptPath))
    : getRemoteManagedCommand(scriptPath)
}

export function getManagedLifecycleHook(scriptPath: string): HookCommandConfig {
  return buildManagedCommandHook(getManagedCommand(scriptPath, { neutralJsonWhenMissing: true }))
}

export function hasSameManagedHookInvocation(
  actual: HookCommandConfig,
  expected: HookCommandConfig
): boolean {
  return (
    actual.command === expected.command &&
    (actual.async === true) === (expected.async === true) &&
    actual.shell === expected.shell &&
    JSON.stringify(actual.args ?? []) === JSON.stringify(expected.args ?? [])
  )
}

/** The planned events that carry none of `formsFor(event)`. */
export function findMissingManagedEventHooks(
  config: HooksConfig,
  eventNames: string[],
  formsFor: (eventName: string) => HookCommandConfig[]
): string[] {
  return eventNames.filter((eventName) => {
    const definitions = config.hooks?.[eventName]
    const hooks = Array.isArray(definitions)
      ? definitions.flatMap((definition) => definition.hooks ?? [])
      : []
    return !formsFor(eventName).some((expected) =>
      hooks.some((hook) => hasSameManagedHookInvocation(hook, expected))
    )
  })
}

export function getRemoteManagedCommand(scriptPath: string): string {
  return getManagedCommand(scriptPath, { neutralJsonWhenMissing: true })
}

export function applyManagedHooks(
  config: HooksConfig,
  hookForEvent: (eventName: string) => HookCommandConfig,
  scriptFileName: string,
  plan: ClaudeManagedHookPlan
): HooksConfig {
  const nextHooks = { ...config.hooks }
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)

  for (const event of plan.install) {
    const current = nextHooks[event.eventName]
    const cleaned = Array.isArray(current) ? removeManagedCommands(current, isManagedCommand) : []
    const next = hookForEvent(event.eventName)
    // Claude ignores async hook output. Keep the user's async choice without asking main to hold.
    const priorAsync =
      event.eventName === 'PermissionRequest' &&
      Array.isArray(current) &&
      current.some(
        (entry) =>
          Array.isArray(entry.hooks) &&
          entry.hooks.some((hook) => isManagedCommand(hook.command) && hook.async === true)
      )
    const hook = priorAsync ? nonBlockingClaudePermissionHook(next) : next
    const definition: HookDefinition = {
      ...event.definition,
      hooks: [hook]
    }
    nextHooks[event.eventName] = [...cleaned, definition]
  }

  for (const event of plan.retire) {
    const current = nextHooks[event.eventName]
    if (!Array.isArray(current) || current.length === 0) {
      continue
    }
    const cleaned = removeManagedCommands(current, isManagedCommand)
    if (cleaned.length === 0) {
      delete nextHooks[event.eventName]
    } else {
      nextHooks[event.eventName] = cleaned
    }
  }

  return { ...config, hooks: nextHooks }
}

export type StatusLineSlotState = 'managed' | 'user' | 'empty'

// Why: install policy needs "user owns the slot" vs "slot is empty" vs "ours" — an empty slot
// after a prior install means the user deleted the managed entry, which install must respect.
export function getStatusLineSlotState(
  config: HooksConfig,
  scriptFileName = getStatusLineScriptFileName()
): StatusLineSlotState {
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)
  const current = config.statusLine
  const currentCommand =
    isPlainObject(current) && typeof current.command === 'string' ? current.command : null
  if (!currentCommand) {
    return 'empty'
  }
  return isManagedCommand(currentCommand) ? 'managed' : 'user'
}

// Why: records that the managed statusline was installed once, so a later empty slot reads as user opt-out.
export function getStatusLineInstallMarkerPath(settings = CLAUDE_HOOK_SETTINGS): string {
  return getSharedManagedScriptPath(`${getStatusLineScriptBaseName(settings)}.installed`)
}

// Why: statusLine is a single settings slot, not a hooks array — never overwrite a
// user-owned status line; the usage feed then simply falls back to the OAuth poll.
export function applyManagedStatusLine(
  config: HooksConfig,
  command: string,
  scriptFileName = getStatusLineScriptFileName()
): HooksConfig {
  if (getStatusLineSlotState(config, scriptFileName) === 'user') {
    return config
  }
  return { ...config, statusLine: { type: 'command', command } }
}

export function removeManagedStatusLine(
  config: HooksConfig,
  scriptFileName = getStatusLineScriptFileName()
): { config: HooksConfig; changed: boolean } {
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)
  const current = config.statusLine
  const currentCommand =
    isPlainObject(current) && typeof current.command === 'string' ? current.command : null
  if (!currentCommand || !isManagedCommand(currentCommand)) {
    return { config, changed: false }
  }
  const next = { ...config }
  delete next.statusLine
  return { config: next, changed: true }
}

export function removeManagedHooks(
  config: HooksConfig,
  scriptFileName = getManagedScriptFileName()
): {
  config: HooksConfig
  changed: boolean
} {
  const nextHooks = { ...config.hooks }
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)
  let changed = false

  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (JSON.stringify(cleaned) !== JSON.stringify(definitions)) {
      changed = true
    }
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }

  return {
    config: { ...config, hooks: nextHooks },
    changed
  }
}
