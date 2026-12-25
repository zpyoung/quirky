import {
  verifiedToolSource,
  type ToolSourceResolver,
  type VerifyToolAgent
} from './plugin-tool-source'
import { toolRequest, toolResult, toolCatalog } from '../../shared/plugins/plugin-tools'
import { z } from 'zod'
import { pairedDeviceError } from './paired-resource-redaction'
import { deviceGrants } from './plugin-device-grants'
import {
  pluginSearchReplySchema,
  pluginSearchRequestSchema
} from '../../shared/plugins/plugin-search'
import { projectScope } from '../../shared/plugins/project-catalog'
import type { PluginWorkerController } from './plugin-worker-controller'
import type {
  PluginInvocation,
  PluginCaller as Caller
} from '../../shared/plugins/plugin-host-protocol'
import { PluginHostServiceError } from './plugin-host-method-bindings'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { isLoopWork } from './plugin-loop-work'
import type { AgentChat, RequestScope } from './plugin-requests'
import type { LoopWorkCause } from '../fork-loops/loop-nested-start'

export function assertPluginWorkerCommand(plugin: ValidDiscoveredPlugin, commandId: string): void {
  const command = plugin.manifest.contributes.commands.find((entry) => entry.id === commandId)
  if (!command) {
    throw new PluginHostServiceError(
      'invalid_request',
      `plugin ${plugin.pluginKey} does not contribute command ${commandId}`
    )
  }
  if (command.openPanel || plugin.manifest.contributes.consultExports?.command === commandId) {
    throw new Error('scope_denied')
  }
  // Declarative aliases are renderer-owned and must never cross the worker
  // activation boundary, even if a compromised renderer invokes IPC directly.
  if (command.action !== undefined) {
    throw new PluginHostServiceError(
      'invalid_request',
      `plugin ${plugin.pluginKey} command ${commandId} is a built-in action alias`
    )
  }
}

function callerProjects(plugin: ValidDiscoveredPlugin, caller: Caller) {
  const grants = plugin.projectScopes ?? []
  if (caller.kind !== 'paired-device') {
    return grants
  }
  const approved = new Set(deviceGrants(caller.subject, plugin.pluginKey))
  return grants.filter((key) => approved.has(key))
}
function relatedReadProjects(plugin: ValidDiscoveredPlugin, caller: Caller) {
  return plugin.manifest.requires?.['projects.relatedReads'] === 1 && caller.kind !== 'bot'
    ? { readProjectKeys: callerProjects(plugin, caller) }
    : {}
}

const panelAccess = (plugin: ValidDiscoveredPlugin, commandId: string) =>
  plugin.manifest.contributes.panelCommands?.find((c) => c.id === commandId)?.access

function assertSearchScope(result: unknown, projectKeys: string[]): void {
  const reply = pluginSearchReplySchema.parse(result)
  if (reply.ok && reply.value.items.some((item) => !projectKeys.includes(item.projectKey))) {
    throw new Error('scope_denied')
  }
}

/** Only a project panel command that asked for it learns whether a panel session sent it. */
const withoutPanelStamp = ({ panel: _panel, ...caller }: Caller): Caller => caller

export function scopedPanelCaller(
  plugin: ValidDiscoveredPlugin,
  commandId: string,
  args: unknown,
  caller?: Caller
) {
  const access = panelAccess(plugin, commandId)
  if (access !== 'project' && access !== 'projects' && access !== 'search') {
    return
  }
  if (!caller || !['desktop', 'paired-device'].includes(caller.kind)) {
    throw new Error('scope_denied')
  }
  const permitted = callerProjects(plugin, caller)
  // A search over nothing finds nothing, so a caller can't tell a refused project from an empty one.
  if (!permitted.length && access !== 'search') {
    throw new Error('scope_denied')
  }
  const { requires } = plugin.manifest
  const mobile =
    caller.kind === 'paired-device' &&
    caller.clientKind === 'mobile' &&
    requires?.['panels.mobile'] === 1
  const identity = {
    kind: caller.kind,
    subject: caller.subject,
    ...(mobile ? { clientKind: 'mobile' as const } : {}),
    ...(caller.panel && requires?.['panels.session'] === 1 ? { panel: true as const } : {})
  }
  if (access === 'projects') {
    z.strictObject({}).parse(args)
    return { ...identity, projectKeys: permitted }
  }
  if (access === 'search') {
    const { projectKeys } = pluginSearchRequestSchema.parse(args)
    return {
      ...identity,
      projectKeys: permitted.filter((key) => projectKeys?.includes(key) ?? true)
    }
  }
  const { projectKey } = z.object({ projectKey: projectScope }).parse(args)
  if (!permitted.includes(projectKey)) {
    throw new Error('scope_denied')
  }
  return { ...identity, projectKeys: [projectKey], ...relatedReadProjects(plugin, caller) }
}

export function scopedToolCaller(
  plugin: ValidDiscoveredPlugin,
  commandId: string,
  args: unknown,
  caller?: Pick<PluginInvocation, 'kind' | 'subject'>
): PluginInvocation | undefined {
  const tools = plugin.manifest.contributes.tools
  if (!tools) {
    return
  }
  if (commandId !== tools) {
    if (caller?.kind !== 'desktop' && caller?.kind !== 'job') {
      throw new Error('scope_denied')
    }
    return
  }
  const request = toolRequest.parse(args)
  const { projectKey } = request
  if (caller?.kind === 'avatar' || caller?.kind === 'bot') {
    const names =
      plugin.manifest.contributes[caller.kind === 'bot' ? 'botActions' : 'avatarActions']
    if (
      !names ||
      !plugin.projectScopes?.includes(projectKey) ||
      (request.method === 'call' && !names.includes(request.name))
    ) {
      throw new Error('scope_denied')
    }
    return { ...caller, projectKeys: [projectKey], ...relatedReadProjects(plugin, caller) }
  }
  if (
    !caller ||
    !['desktop', 'local-cli', 'paired-device'].includes(caller.kind) ||
    !callerProjects(plugin, caller).includes(projectKey)
  ) {
    throw new Error('scope_denied')
  }
  return { ...caller, projectKeys: [projectKey], ...relatedReadProjects(plugin, caller) }
}

/** What only the host knows: how to verify the caller's agent or bot, its chat, and who pays. */
export type CommandHostScope = [
  verifyAgent?: VerifyToolAgent,
  checkBot?: () => void,
  chat?: AgentChat,
  loopWork?: LoopWorkCause
]

export async function invokePluginCommand(
  controller: Pick<PluginWorkerController, 'ensure'>,
  enabled: () => ValidDiscoveredPlugin | null,
  pluginKey: string,
  commandId: string,
  args?: unknown,
  requester?: Caller,
  resolver?: ToolSourceResolver,
  checkBot?: () => void,
  chat?: AgentChat,
  loopWork?: LoopWorkCause
) {
  const caller = requester && withoutPanelStamp(requester)
  if (caller?.kind === 'bot') {
    if (!checkBot) {
      throw new Error('scope_denied')
    }
    checkBot()
  }
  const plugin = enabled()
  if (!plugin) {
    throw new Error(`plugin ${pluginKey} is not enabled`)
  }
  assertPluginWorkerCommand(plugin, commandId)
  const panel = scopedPanelCaller(plugin, commandId, args, requester)
  const sidebar =
    panel && plugin.manifest.contributes.slots?.some((slot) => slot.sidebar?.command === commandId)
  const scoped: PluginInvocation | undefined =
    panel ?? scopedToolCaller(plugin, commandId, args, caller)
  const { generation, consentFingerprint } = plugin
  const handle = await controller.ensure(plugin)
  if (!handle.commands.includes(commandId)) {
    throw new Error(`plugin ${pluginKey} registered no handler for ${commandId}`)
  }
  const authenticated = plugin.manifest.requires?.invocation
  const job = plugin.manifest.contributes.jobs?.some((item) => item.command === commandId)
  if (
    authenticated &&
    !scoped &&
    (!caller || (job ? caller.kind !== 'job' : !['desktop', 'local-cli'].includes(caller.kind)))
  ) {
    throw new Error('scope_denied')
  }
  if (
    resolver &&
    scoped?.kind === 'local-cli' &&
    !panel &&
    plugin.manifest.requires?.toolSource === 1
  ) {
    const request = toolRequest.parse(args)
    if (request.method === 'call') {
      const source = await verifiedToolSource(plugin, request.projectKey, resolver)
      const current = enabled()
      if (
        !current ||
        current.generation !== generation ||
        !current.projectScopes?.includes(request.projectKey) ||
        current.consentFingerprint !== consentFingerprint
      ) {
        throw new Error('scope_denied')
      }
      if (source) {
        scoped.source = source
      }
    }
  }
  // Project grants can change while the worker starts.
  if (panel && (sidebar || panel.clientKind === 'mobile')) {
    const current = enabled()
    if (
      !current ||
      current.generation !== generation ||
      current.consentFingerprint !== consentFingerprint
    ) {
      throw new Error('scope_denied')
    }
    const live = scopedPanelCaller(current, commandId, args, requester)
    if (
      !live ||
      live.clientKind !== panel.clientKind ||
      panel.projectKeys.some((key) => !live.projectKeys.includes(key)) ||
      panel.readProjectKeys?.some((key) => !live.readProjectKeys?.includes(key))
    ) {
      throw new Error('scope_denied')
    }
  }
  if (scoped?.kind === 'avatar' || scoped?.kind === 'bot') {
    checkBot?.()
    // Activation can overlap a reload, revoked consent or a change in project grants.
    const current = enabled()
    if (
      !current ||
      !generation ||
      current.generation !== generation ||
      current.consentFingerprint !== consentFingerprint ||
      !scopedToolCaller(current, commandId, args, caller)
    ) {
      throw new Error('scope_denied')
    }
  }
  const work = isLoopWork(loopWork) ? { loopWork } : {}
  const hostScope: [undefined?, RequestScope?] =
    chat || work.loopWork
      ? [undefined, { check: () => {}, ...(chat ? { chat } : {}), ...work }]
      : []
  const answering =
    authenticated && caller
      ? handle.invokeCommand(
          commandId,
          args,
          scoped ?? {
            ...caller,
            projectKeys: plugin.projectScopes ?? []
          },
          ...hostScope
        )
      : work.loopWork
        ? handle.invokeCommand(commandId, args, undefined, undefined, {
            check: () => {},
            ...work
          })
        : handle.invokeCommand(commandId, args)
  const result = await answering.catch((error: unknown) => {
    throw caller?.kind === 'paired-device' ? pairedDeviceError(error) : error
  })
  const current = enabled()
  if (!current || current.generation !== generation) {
    throw new Error('plugin generation is no longer available')
  }
  if (panel) {
    const again = scopedPanelCaller(current, commandId, args, requester)
    if (
      !again ||
      panel.projectKeys.some((key) => !again.projectKeys.includes(key)) ||
      panel.readProjectKeys?.some((key) => !again.readProjectKeys?.includes(key))
    ) {
      throw new Error('scope_denied')
    }
    if (panelAccess(current, commandId) === 'search') {
      assertSearchScope(result, panel.projectKeys)
    }
    if (
      sidebar &&
      caller?.kind === 'paired-device' &&
      result &&
      typeof result === 'object' &&
      'sidebarItems' in result
    ) {
      const { sidebarItems: _sidebarItems, ...panelResult } = result
      return panelResult
    }
    return result
  }
  if (scoped) {
    const again = scopedToolCaller(current, commandId, args, caller)
    if (scoped.readProjectKeys?.some((key) => !again?.readProjectKeys?.includes(key))) {
      throw new Error('scope_denied')
    }
    return toolRequest.parse(args).method === 'list'
      ? toolCatalog.parse(result)
      : toolResult.parse(result)
  }
  return result
}
