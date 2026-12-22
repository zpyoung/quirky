import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallState, AgentHookInstallStatus } from '../../shared/agent-hook-types'
import { createManagedCommandMatcher, writeManagedScript } from '../agent-hooks/installer-utils'
import { refreshManagedScriptIfPresent } from '../agent-hooks/managed-hook-script-refresh'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/hook-post-command'
import {
  readTextFileRemote,
  writeManagedScriptRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installer-utils-remote'
import { POSIX_HOOK_STDIN_DRAIN_COMMAND } from '../agent-hooks/hook-stdin-contract'
import {
  applyJcodeManagedHooks,
  parseJcodeHooksTable,
  removeJcodeManagedHooks,
  type JcodeHooksTable
} from './hook-config'
import {
  getJcodeConfigPath,
  getJcodeManagedCommand,
  getJcodeManagedScriptFileName,
  getJcodeManagedScriptPath,
  getJcodePosixManagedScriptFileName,
  getJcodeRemoteConfigPath,
  getJcodeRemoteManagedCommand,
  JCODE_HOOK_EVENTS
} from './hook-settings'

function getManagedScript(): string {
  return [
    '#!/bin/sh',
    // Why: endpoint file holds the live port/token; PTYs that outlive an Quirky restart carry stale env, so source it to reach the new server (else PTY env).
    // Why: silence the `.` builtin (2>/dev/null + `|| :`) so a TOCTOU race or CRLF-mangled line can't leak shell parse errors into agent transcripts (fail-open).
    'if [ -n "$QUIRKY_AGENT_HOOK_ENDPOINT" ] && [ -r "$QUIRKY_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$QUIRKY_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    // Why before the env guard: pre_tool is jcode's gate — it writes the tool input to
    // our stdin and waits for us, so stdin must be drained before ANY exit path or a
    // tool input larger than the pipe buffer stalls the agent mid-write.
    'if [ "$JCODE_HOOK_EVENT" = pre_tool ]; then',
    `  ${POSIX_HOOK_STDIN_DRAIN_COMMAND}`,
    'fi',
    'if [ -z "$QUIRKY_AGENT_HOOK_PORT" ] || [ -z "$QUIRKY_AGENT_HOOK_TOKEN" ] || [ -z "$QUIRKY_PANE_KEY" ]; then',
    '  exit 0',
    'fi',
    // Why the env var rather than a stdin capture: jcode hands the hook its payload as
    // a ready JSON object (capped at 16 KB), so Quirky forwards it verbatim instead of
    // hand-building JSON in shell, which is unsafe for arbitrary text.
    'payload="$JCODE_HOOK_PAYLOAD"',
    'quirky_post_jcode_event() {',
    ...buildPosixAgentHookPostCommand('jcode').map((line) => `  ${line}`),
    '}',
    // Why detached on the gate: jcode reads this script's stderr to EOF before it
    // releases the tool call, so an inherited pipe would hold the tool open for as long
    // as the POST ran. Quirky observes the tool live and adds no latency; the gate always
    // allows, because Quirky never blocks a jcode tool.
    'if [ "$JCODE_HOOK_EVENT" = pre_tool ]; then',
    '  quirky_post_jcode_event >/dev/null 2>&1 &',
    'else',
    '  quirky_post_jcode_event >/dev/null 2>&1 || :',
    'fi',
    'exit 0',
    ''
  ].join('\n')
}

export class JcodeHookService {
  getStatus(): AgentHookInstallStatus {
    const configPath = getJcodeConfigPath()
    const scriptPath = getJcodeManagedScriptPath()
    const table = readJcodeHooksTable(configPath)
    if (table === null) {
      return {
        agent: 'jcode',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse jcode config.toml [hooks] table'
      }
    }
    const scriptPresent = existsSync(scriptPath)
    const managedCommand = getJcodeManagedCommand(scriptPath)
    const isManaged = createManagedCommandMatcher(getJcodeManagedScriptFileName())
    const missing: string[] = []
    const outdated: string[] = []
    const userOwned: string[] = []
    let managedCount = 0
    for (const event of JCODE_HOOK_EVENTS) {
      const value = table[event]
      const commands = typeof value === 'string' ? [value] : (value ?? [])
      // A stale duplicate beside the current command still runs, so only a lone current entry counts.
      if (commands.includes(managedCommand) && commands.filter(isManaged).length === 1) {
        managedCount += 1
      } else if (commands.some(isManaged)) {
        outdated.push(event)
      } else if (typeof value === 'string') {
        userOwned.push(event)
      } else {
        // Install appends Quirky to user arrays, so they count as missing rather than user-owned.
        missing.push(event)
      }
    }
    const hasManagedEntries = managedCount > 0 || outdated.length > 0
    const managedHooksPresent = hasManagedEntries || scriptPresent
    let state: AgentHookInstallState
    let detail: string | null
    if (managedCount === JCODE_HOOK_EVENTS.length && scriptPresent) {
      state = 'installed'
      detail = null
    } else if (!hasManagedEntries && missing.length === JCODE_HOOK_EVENTS.length) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      const parts: string[] = []
      if (hasManagedEntries && !scriptPresent) {
        parts.push('Managed hook script missing')
      }
      if (outdated.length > 0) {
        parts.push(`Managed hook command outdated for events: ${outdated.join(', ')}`)
      }
      if (missing.length > 0) {
        parts.push(`Managed hook missing for events: ${missing.join(', ')}`)
      }
      if (userOwned.length > 0) {
        parts.push(`User-owned hooks kept for events: ${userOwned.join(', ')}`)
      }
      detail = parts.join('; ')
    }
    return { agent: 'jcode', state, configPath, managedHooksPresent, detail }
  }

  install(): AgentHookInstallStatus {
    const configPath = getJcodeConfigPath()
    const scriptPath = getJcodeManagedScriptPath()
    const table = readJcodeHooksTable(configPath)
    if (table === null) {
      return {
        agent: 'jcode',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse jcode config.toml [hooks] table'
      }
    }
    writeManagedScript(scriptPath, getManagedScript())
    const content = readConfigContent(configPath)
    const edited = applyJcodeManagedHooks(
      content,
      JCODE_HOOK_EVENTS,
      getJcodeManagedCommand(scriptPath),
      getJcodeManagedScriptFileName()
    )
    writeConfigContent(configPath, edited.content)
    return this.getStatus()
  }

  // Why: jcode invokes the script path recorded in its own config.toml, so an Quirky
  // upgrade that changes the script body must rewrite the file the user already has.
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getJcodeManagedScriptPath(), getManagedScript())
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = getJcodeRemoteConfigPath(remoteHome)
    const remoteScriptFileName = getJcodePosixManagedScriptFileName()
    const remoteScriptPath = `${remoteHome.replace(/\/+$/, '')}/.quirky/agent-hooks/${remoteScriptFileName}`
    try {
      const body = await readTextFileRemote(sftp, remoteConfigPath)
      const content = body === null ? '' : body
      const parsed = parseJcodeHooksTable(content)
      if (parsed === null) {
        return {
          agent: 'jcode',
          state: 'error',
          configPath: remoteConfigPath,
          managedHooksPresent: false,
          detail: 'Could not parse remote jcode config.toml [hooks] table'
        }
      }
      // Why: write script before settings so a mid-install failure never leaves config referencing a missing script.
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript())
      const edited = applyJcodeManagedHooks(
        content,
        JCODE_HOOK_EVENTS,
        getJcodeRemoteManagedCommand(remoteScriptPath),
        remoteScriptFileName
      )
      await writeTextFileRemoteAtomic(sftp, remoteConfigPath, edited.content)
      return {
        agent: 'jcode',
        state: edited.userOwnedEvents.length > 0 ? 'partial' : 'installed',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail:
          edited.userOwnedEvents.length > 0
            ? `User-owned hooks kept for events: ${edited.userOwnedEvents.join(', ')}`
            : null
      }
    } catch (error) {
      return {
        agent: 'jcode',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: error instanceof Error ? error.message : String(error)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getJcodeConfigPath()
    const content = readConfigContent(configPath)
    const removed = removeJcodeManagedHooks(content, getJcodeManagedScriptFileName())
    if (removed.changed) {
      writeConfigContent(configPath, removed.content)
    }
    return this.getStatus()
  }
}

export const jcodeHookService = new JcodeHookService()

function readJcodeHooksTable(configPath: string): JcodeHooksTable | null {
  if (!existsSync(configPath)) {
    return {}
  }
  try {
    return parseJcodeHooksTable(readFileSync(configPath, 'utf-8'))
  } catch {
    return null
  }
}

function readConfigContent(configPath: string): string {
  try {
    return existsSync(configPath) ? readFileSync(configPath, 'utf-8') : ''
  } catch {
    return ''
  }
}

function writeConfigContent(configPath: string, content: string): void {
  // Why: skip the write when the on-disk content is already identical (same
  // no-op guard as writeHooksJson) so repeated install() calls stay inert.
  if (readConfigContent(configPath) === content) {
    return
  }
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, content, 'utf-8')
}
