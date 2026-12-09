import { basename } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-types'
import {
  buildWindowsAgentHookCurlPostCommand,
  writeHooksJson,
  writeManagedScript
} from '../agent-hooks/installer-utils'
import { refreshManagedScriptIfPresent } from '../agent-hooks/managed-hook-script-refresh'
import {
  readTextFileRemote,
  writeHooksJsonRemote,
  writeManagedScriptRemote
} from '../agent-hooks/installer-utils-remote'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines,
  buildWindowsHookStdinDrainEpilogue
} from '../agent-hooks/hook-stdin-contract'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/hook-post-command'
import {
  applyZCodeManagedHooks,
  getZCodeAppCliSettingsPath,
  getZCodeConfigPath,
  getZCodeManagedCommand,
  getZCodeManagedScriptFileName,
  getZCodeManagedScriptPath,
  getZCodePosixManagedScriptFileName,
  getZCodeRemoteAppCliSettingsPath,
  getZCodeRemoteConfigPath,
  getZCodeRemoteManagedCommand,
  isZCodeHooksEnabled,
  readManagedZCodeHookEvents,
  removeZCodeManagedHooks,
  ZCODE_HOOK_EVENTS,
  type ZCodeConfig
} from './hook-settings'
import {
  readZCodeConfigSource,
  serializeZCodeConfig,
  toZCodeConfigSource,
  type ZCodeConfigSource
} from './hook-config-json'

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal',
      // Why: endpoint file holds the live port/token; a PTY that outlives an Quirky restart carries stale env, so `call` it to refresh (else PTY env).
      'if defined QUIRKY_AGENT_HOOK_ENDPOINT if exist "%QUIRKY_AGENT_HOOK_ENDPOINT%" call "%QUIRKY_AGENT_HOOK_ENDPOINT%" 2>nul',
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookCurlPostCommand('zcode'),
      'exit /b 0',
      ...buildWindowsHookStdinDrainEpilogue(),
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('zcode'),
    // Why: endpoint file holds the live port/token; PTYs that outlive an Quirky restart carry stale env, so source it to reach the new server (else PTY env).
    // Why: silence the `.` builtin (2>/dev/null + `|| :`) so a TOCTOU race can't leak shell parse errors into agent transcripts (fail-open).
    'if [ -n "$QUIRKY_AGENT_HOOK_ENDPOINT" ] && [ -r "$QUIRKY_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$QUIRKY_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$QUIRKY_AGENT_HOOK_PORT" ] || [ -z "$QUIRKY_AGENT_HOOK_TOKEN" ] || [ -z "$QUIRKY_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    ...buildPosixAgentHookPostCommand('zcode').map((line, index, lines) =>
      index === lines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
    ),
    'exit 0',
    ''
  ].join('\n')
}

function zcodeHookError(configPath: string, detail: string): AgentHookInstallStatus {
  return { agent: 'zcode', state: 'error', configPath, managedHooksPresent: false, detail }
}

function buildStatus(
  config: ZCodeConfig,
  configPath: string,
  scriptFileName: string
): AgentHookInstallStatus {
  const base = { agent: 'zcode' as const, configPath }
  const present = readManagedZCodeHookEvents(config, scriptFileName)
  const missing = ZCODE_HOOK_EVENTS.filter((event) => !present.has(event))
  // Why: ZCode ships `hooks.enabled: false` by default, so registered events alone prove
  // nothing — an install that left the flag off would never deliver a single event.
  const hooksEnabled = isZCodeHooksEnabled(config)

  if (missing.length === 0 && hooksEnabled) {
    return { ...base, state: 'installed', managedHooksPresent: true, detail: null }
  }
  if (present.size === 0) {
    return { ...base, state: 'not_installed', managedHooksPresent: false, detail: null }
  }
  const reasons = [
    missing.length > 0 ? `events: ${missing.join(', ')}` : '',
    hooksEnabled ? '' : '`hooks.enabled` is false, so ZCode runs no hooks'
  ].filter(Boolean)
  return { ...base, state: 'partial', managedHooksPresent: true, detail: reasons.join('; ') }
}

/** Null source means the file exists but could not be read or parsed. */
type ZCodeHookFile = { path: string; source: ZCodeConfigSource | null; readError?: string }

// zcode-app-cli creates setting.json on first launch and migrates config.json into it; a stub would pre-empt that.
function withExistingSettingsFile(config: ZCodeHookFile, settings: ZCodeHookFile): ZCodeHookFile[] {
  return settings.source?.text === null || settings.path === config.path
    ? [config]
    : [config, settings]
}

function readLocalHookFiles(): ZCodeHookFile[] {
  const read = (path: string): ZCodeHookFile => ({ path, source: readZCodeConfigSource(path) })
  return withExistingSettingsFile(read(getZCodeConfigPath()), read(getZCodeAppCliSettingsPath()))
}

function readHookFileStatus(
  { path, source }: ZCodeHookFile,
  scriptFileName: string
): AgentHookInstallStatus {
  return source
    ? buildStatus(source.config, path, scriptFileName)
    : zcodeHookError(path, `Could not read ZCode ${basename(path)}`)
}

// Upstream ZCode and zcode-app-cli each read only their own file, so both must carry the hooks.
function combineHookFilePair(
  config: AgentHookInstallStatus,
  settings: AgentHookInstallStatus
): AgentHookInstallStatus {
  // Either file carrying hooks must keep uninstall cleanup in play, even if the other is broken.
  const managedHooksPresent = config.managedHooksPresent || settings.managedHooksPresent
  if (config.state === 'error' || config.state === settings.state) {
    return { ...config, managedHooksPresent }
  }
  if (settings.state === 'error') {
    return { ...settings, managedHooksPresent }
  }
  const incomplete =
    config.state === 'partial' || settings.state === 'installed' ? config : settings
  return {
    ...incomplete,
    state: 'partial',
    managedHooksPresent: true,
    detail: incomplete.detail ?? 'Quirky hooks are missing from this file'
  }
}

// Lists every file Quirky edits so status discloses setting.json too.
function combineHookFileStatuses(statuses: AgentHookInstallStatus[]): AgentHookInstallStatus {
  const combined = statuses.reduce(combineHookFilePair)
  const additionalConfigPaths = statuses
    .map((status) => status.configPath)
    .filter((path) => path !== combined.configPath)
  return additionalConfigPaths.length > 0 ? { ...combined, additionalConfigPaths } : combined
}

export class ZCodeHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getZCodeManagedScriptPath(), getManagedScript())
  }

  getStatus(): AgentHookInstallStatus {
    const scriptFileName = getZCodeManagedScriptFileName()
    return combineHookFileStatuses(
      readLocalHookFiles().map((file) => readHookFileStatus(file, scriptFileName))
    )
  }

  install(): AgentHookInstallStatus {
    const scriptPath = getZCodeManagedScriptPath()
    const scriptFileName = getZCodeManagedScriptFileName()
    const command = getZCodeManagedCommand(scriptPath)
    const files = readLocalHookFiles()
    // Why: write the script first so no config points at a missing file.
    if (files.some((file) => file.source)) {
      writeManagedScript(scriptPath, getManagedScript())
    }
    for (const { path, source } of files) {
      if (!source) {
        continue
      }
      const nextConfig = applyZCodeManagedHooks(source.config, command, scriptFileName)
      writeHooksJson(path, nextConfig, {
        serialized: serializeZCodeConfig(source.text, nextConfig)
      })
    }
    return this.getStatus()
  }

  // Install the ZCode hook on an SSH execution host, where the shell contract is POSIX.
  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = getZCodeRemoteConfigPath(remoteHome)
    // Why: remote-Windows is out of scope; process.platform describes the local box, not the host.
    const remoteScriptFileName = getZCodePosixManagedScriptFileName()
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.quirky/agent-hooks/${remoteScriptFileName}`
    // Per-file so an unreadable setting.json still lets config.json install, matching local install().
    const readRemote = async (path: string): Promise<ZCodeHookFile> => {
      try {
        const text = await readTextFileRemote(sftp, path)
        return { path, source: toZCodeConfigSource(text, `remote ZCode ${basename(path)}`) }
      } catch (err) {
        return { path, source: null, readError: err instanceof Error ? err.message : String(err) }
      }
    }
    try {
      const [config, settings] = await Promise.all([
        readRemote(remoteConfigPath),
        readRemote(getZCodeRemoteAppCliSettingsPath(remoteHome))
      ])
      const files = withExistingSettingsFile(config, settings)
      const command = getZCodeRemoteManagedCommand(remoteScriptPath)
      if (files.some((file) => file.source)) {
        await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      }
      const statuses: AgentHookInstallStatus[] = []
      for (const { path, source, readError } of files) {
        if (!source) {
          statuses.push(
            zcodeHookError(path, readError ?? `Could not parse remote ZCode ${basename(path)}`)
          )
          continue
        }
        const nextConfig = applyZCodeManagedHooks(source.config, command, remoteScriptFileName)
        await writeHooksJsonRemote(sftp, path, nextConfig, {
          serialized: serializeZCodeConfig(source.text, nextConfig)
        })
        statuses.push(buildStatus(nextConfig, path, remoteScriptFileName))
      }
      return combineHookFileStatuses(statuses)
    } catch (err) {
      return zcodeHookError(remoteConfigPath, err instanceof Error ? err.message : String(err))
    }
  }

  remove(): AgentHookInstallStatus {
    const scriptFileName = getZCodeManagedScriptFileName()
    for (const { path, source } of readLocalHookFiles()) {
      if (!source) {
        continue
      }
      const { config: nextConfig, changed } = removeZCodeManagedHooks(source.config, scriptFileName)
      if (changed) {
        writeHooksJson(path, nextConfig, {
          serialized: serializeZCodeConfig(source.text, nextConfig)
        })
      }
    }
    return this.getStatus()
  }
}

export const zcodeHookService = new ZCodeHookService()
