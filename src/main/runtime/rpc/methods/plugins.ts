import { loopWorkCauseFor } from './fork-loops/service-binding'
import { rpcCallerOperationKey } from '../rpc-caller-identity'
import { WorkflowPreferencesParams } from '../../../../shared/rpc-contract/agent-session-workflow-params'
import { workflowPreferences } from '../../../native-chat/workflows/chat-host'
import { verifyWorkflowOwner } from './structured-agent-session-workflow'
import {
  pluginClientApi,
  protocolForHost,
  peerCatalog
} from '../../../plugins/plugin-client-protocol'
import { installChatRegistry } from '../../../plugins/plugin-chat-registry'
import { managePlugin } from '../../../plugins/plugin-management'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import type { PluginPanelEntry } from '../../../../shared/plugins/plugin-panel-bridge'
import { listPluginsForClients } from '../../../plugins/plugin-client-list'
import type { PluginListEntry } from '../../../plugins/plugin-list-projection'
import type { PluginService } from '../../../plugins/plugin-service'
import { mobilePluginPanelMethods } from './mobile-plugin-panel-sessions'
import { pluginAgentModelMethods } from './plugins-agent-models'
import { pairedLiveResourceMethods } from './plugins-live-resources'
import { resourceViewMethods } from './plugins-resource-views'
import { pluginApprovalMethods } from './plugins-approvals'
import type { PluginConsentRequest } from '../../../../shared/plugins/plugin-consent-request'
import { refuseWhilePluginAgentRuns } from '../../../plugins/plugin-agent-running-chats'
import { installBotActionHost } from '../../../plugins/plugin-bot-actions'
import { installHostRequestOwner } from '../../../plugins/workspace-provider-request'
import { listAvatarActions, runAvatarAction } from '../../../plugins/plugin-avatar-actions'
import {
  PluginReadExportParams,
  PluginReadProviderParams,
  PluginRunActionParams,
  PluginManageParams,
  PluginInvokeCommandParams,
  PluginPanelPushSubscribeParams,
  PluginReadPanelEntryParams,
  PluginRestartServiceParams,
  PluginSetSecretParams,
  PluginToolsParams,
  PluginSetEnabledParams,
  PluginGrantProjectsParams,
  PluginSystemParams,
  PluginConsentParams,
  PluginsPanelActionParams
} from '../../../../shared/rpc-contract/plugins-params'

/**
 * Serve/headless parity surface: the same consent, enablement, panel-action,
 * and command paths the desktop IPC handlers expose, over runtime RPC. Both
 * routes execute through PluginService's single chokepoint, so a permission
 * decision can never differ between a local window and a paired client.
 */

// Why: RpcContext only carries the QuirkyRuntimeService, and plugins are a
// separate composition-root service — inject via module setter the way the
// desktop entry wires it, instead of widening the shared RPC context type.
let pluginServiceForRpc: PluginService | null = null
// Consent/enablement need the settings Store too, so the entry injects bound
// closures instead of the store itself.
let pluginConsentForRpc: ((request: PluginConsentRequest) => Promise<void>) | null = null
let pluginEnablementForRpc: ((pluginKey: string, enabled: boolean) => Promise<void>) | null = null
let pluginGrantsForRpc: ((pluginKey: string, projectKeys: string[]) => Promise<void>) | null = null
let pluginSystemForRpc: PluginSystemForRpc | null = null

type PluginSystemForRpc = {
  isSystemEnabled: () => boolean
  turnOnSystem: () => Promise<string[]>
}

export function setPluginServiceForRpc(
  service: PluginService | null,
  writes?: {
    applyConsent: (request: PluginConsentRequest) => Promise<void>
    applyEnablement: (pluginKey: string, enabled: boolean) => Promise<void>
    applyProjectGrants?: (pluginKey: string, projectKeys: string[]) => Promise<void>
  } & Partial<PluginSystemForRpc>
): void {
  installChatRegistry(service?.chat)
  installBotActionHost(service)
  installHostRequestOwner(service)
  pluginServiceForRpc = service
  pluginConsentForRpc = writes?.applyConsent ?? null
  pluginEnablementForRpc = writes?.applyEnablement ?? null
  pluginGrantsForRpc = writes?.applyProjectGrants ?? null
  pluginSystemForRpc =
    writes?.isSystemEnabled && writes.turnOnSystem
      ? { isSystemEnabled: writes.isSystemEnabled, turnOnSystem: writes.turnOnSystem }
      : null
}

/** The plugin service for host code that has to go on without one. */
export function currentPluginService(): PluginService | null {
  return pluginServiceForRpc
}

function requirePluginService(): PluginService {
  if (!pluginServiceForRpc) {
    throw new Error('Plugin service is not available on this runtime')
  }
  return pluginServiceForRpc
}

// Why: narrower than host-admin, which paired desktops hold; widening a plugin's reach is owner-only.
function requireLocalOwner(context: RpcContext): void {
  const evidence = context.orchestrationCompatibilityEvidence
  if (
    (context.caller?.kind !== 'desktop' && context.caller?.kind !== 'local-cli') ||
    context.clientKind !== undefined ||
    context.pairedDeviceId !== undefined ||
    context.orchestrationCaller !== undefined ||
    evidence?.host?.kind === 'ssh' ||
    (evidence && context.runtime.verifiedTerminalAgent(evidence))
  ) {
    throw new Error('scope_denied')
  }
}

function pairedActionReader(context: RpcContext) {
  const caller = context.caller
  return caller?.kind === 'paired-device'
    ? { kind: 'paired-device' as const, subject: caller.deviceId }
    : undefined
}

async function listForRpc(): Promise<PluginListEntry[]> {
  return listPluginsForClients(requirePluginService())
}

function rpcPanelOwner(context: RpcContext): string {
  // Why: the bearer session must not cross paired-client connections even
  // when two sockets authenticate as the same device.
  return `runtime:${context.connectionId ?? context.clientId ?? 'local'}`
}

function bindRpcPanelOwner(service: PluginService, context: RpcContext): string {
  const ownerKey = rpcPanelOwner(context)
  service.panels.bindOwnerSignal(ownerKey, context.signal)
  return ownerKey
}

export const PLUGIN_METHODS = [
  ...mobilePluginPanelMethods(requirePluginService, listForRpc),
  ...pluginApprovalMethods(requirePluginService),
  ...pluginAgentModelMethods(requirePluginService),
  ...pairedLiveResourceMethods(requirePluginService),
  ...resourceViewMethods(requirePluginService),
  defineStreamingMethod({
    name: 'plugins.panelPushSubscribe',
    permission: 'workspace',
    params: PluginPanelPushSubscribeParams,
    handler: async (params, context, emit) => {
      const service = requirePluginService()
      await service.whenReady()
      bindRpcPanelOwner(service, context)
      await new Promise<void>((resolve) => {
        const stop = service.panelPush.subscribe((push) => {
          if (push.pluginKey === params.pluginKey) {
            emit({ type: 'push', push })
          }
        })
        const stopChanges = service.onChanged(() => emit({ type: 'changed' }))
        const finish = (): void => {
          stop()
          stopChanges()
          context.signal?.removeEventListener('abort', finish)
          resolve()
        }
        if (context.signal?.aborted) {
          finish()
        } else {
          context.signal?.addEventListener('abort', finish, { once: true })
          emit({ type: 'ready' })
        }
      })
    }
  }),
  defineMethod({
    name: 'plugins.restartService',
    permission: 'host-admin',
    params: PluginRestartServiceParams,
    handler: async (params) => {
      const service = requirePluginService()
      await service.whenReady()
      await service.restartService(params.pluginKey, params.serviceId)
      return listForRpc()
    }
  }),
  defineMethod({
    name: 'plugins.setSecret',
    permission: 'host-admin',
    params: PluginSetSecretParams,
    handler: async (params) => {
      const service = requirePluginService()
      await service.whenReady()
      await service.setServiceSecret(params.pluginKey, params.name, params.value)
      return listForRpc()
    }
  }),
  defineMethod({
    name: 'plugins.manage',
    permission: 'host-admin',
    params: PluginManageParams,
    handler: async (params) => {
      if (params.action === 'purge') {
        throw new Error('Owner review required in desktop Settings')
      }
      if (params.action === 'unlink') {
        refuseWhilePluginAgentRuns({ pluginKey: params.pluginKey }, params.stopRunning)
      }
      return managePlugin(requirePluginService(), params)
    }
  }),
  defineMethod({
    name: 'plugins.listActions',
    permission: 'workspace',
    params: null,
    handler: async (_params, context) => {
      if (context.caller?.kind === 'avatar') {
        return listAvatarActions(requirePluginService(), context.caller.sessionId)
      }
      const reader = pairedActionReader(context)
      if (reader && pluginServiceForRpc) {
        return listAvatarActions(pluginServiceForRpc, reader.subject, reader)
      }
      throw new Error('scope_denied')
    }
  }),
  defineMethod({
    name: 'plugins.runAction',
    permission: 'workspace',
    params: PluginRunActionParams,
    handler: async (params, context) => {
      if (context.caller?.kind === 'avatar') {
        return runAvatarAction(requirePluginService(), context.caller.sessionId, params)
      }
      const reader = pairedActionReader(context)
      if (reader && params.readOnly === true) {
        return runAvatarAction(requirePluginService(), reader.subject, params, reader)
      }
      throw new Error('scope_denied')
    }
  }),
  defineMethod({
    name: 'plugins.readExport',
    permission: 'workspace',
    params: PluginReadExportParams,
    handler: async (params, context) => {
      if (context.caller?.kind !== 'avatar') {
        throw new Error('scope_denied')
      }
      const service = requirePluginService()
      await service.whenReady()
      const project = service.options.projectId
      if (!project) {
        throw new Error('scope_denied')
      }
      return service.workflows.callExport(
        params.pluginKey,
        project,
        'avatar',
        params.name,
        params.version,
        params.input
      )
    }
  }),
  defineMethod({
    name: 'plugins.readProvider',
    permission: 'workspace',
    params: PluginReadProviderParams,
    handler: async (request, { caller }) => {
      if (!caller || caller.kind === 'avatar') {
        throw new Error('scope_denied')
      }
      return requirePluginService().providers.read(request, {
        kind: caller.kind,
        subject: rpcCallerOperationKey(caller)
      })
    }
  }),
  defineStreamingMethod({
    name: 'plugins.workflowChanges',
    permission: 'workspace',
    params: null,
    handler: async (_, ctx, emit) => {
      verifyWorkflowOwner(ctx)
      const service = requirePluginService()
      await service.whenReady()
      if (!ctx.signal || ctx.signal.aborted) {
        return
      }
      const signal = ctx.signal
      await new Promise<void>((resolve) => {
        const stop = service.onChanged(() => emit({ type: 'changed' }))
        signal.addEventListener(
          'abort',
          () => {
            stop()
            resolve()
          },
          { once: true }
        )
        emit({ type: 'ready' })
      })
    }
  }),
  defineMethod({
    name: 'plugins.workflowCatalog',
    permission: 'workspace',
    params: null,
    handler: async (_, ctx) => {
      verifyWorkflowOwner(ctx)
      const service = requirePluginService()
      await service.whenReady()
      return service.chat.list()
    }
  }),
  defineMethod({
    name: 'plugins.workflowPreferences',
    permission: 'workspace',
    params: WorkflowPreferencesParams,
    handler: async (params, ctx) => {
      verifyWorkflowOwner(ctx)
      const { pluginKey, workflowId, generation, values } = params
      const binding = requirePluginService().chat.settings(pluginKey, workflowId)
      if (binding.route.generation !== generation) {
        throw new Error('stale_generation')
      }
      if (values) {
        for (const [id, value] of Object.entries(values)) {
          const pref = binding.route.workflow.preferences?.find((p) => p.id === id)
          if (!pref || value.length > pref.maxLength) {
            throw new Error('Invalid preference')
          }
        }
      }
      return workflowPreferences(pluginKey, workflowId, binding.source, values)
    }
  }),
  defineMethod({
    name: 'plugins.list',
    permission: 'workspace',
    params: null,
    handler: async (_params, context) => peerCatalog(await listForRpc(), context)
  }),
  defineMethod({
    name: 'plugins.protocol',
    permission: 'workspace',
    params: null,
    handler: async () => {
      requirePluginService()
      return protocolForHost()
    }
  }),
  defineMethod({
    name: 'plugins.listExports',
    permission: 'workspace',
    params: null,
    handler: async (_params, context) => {
      if (context.caller?.kind !== 'avatar') {
        throw new Error('scope_denied')
      }
      const service = requirePluginService()
      await service.whenReady()
      return service.workflows.exportsFor(service.options.projectId, 'avatar')
    }
  }),
  defineMethod({
    // Why: headless serve has no consent dialog — an explicit consent call is
    // the only way a pending plugin becomes active on a server.
    name: 'plugins.consent',
    permission: 'host-admin',
    params: PluginConsentParams,
    handler: async ({ stopRunning, ...consent }) => {
      const service = requirePluginService()
      await service.whenReady()
      if (!pluginConsentForRpc) {
        throw new Error('Plugin consent is not available on this runtime')
      }
      if (consent.decision === 'keep-disabled') {
        refuseWhilePluginAgentRuns({ pluginKey: consent.pluginKey }, stopRunning)
      }
      await pluginConsentForRpc(consent)
      return listForRpc()
    }
  }),
  defineMethod({
    // Why: a host with no window has no Settings toggle; with one, only that toggle turns it on.
    name: 'plugins.system',
    permission: 'host-admin',
    params: PluginSystemParams,
    handler: async ({ turnOn }, context) => {
      requireLocalOwner(context)
      if (!pluginSystemForRpc) {
        throw new Error('The plugin system setting is not available on this runtime')
      }
      const headless = context.runtime.isPluginOwnerHeadless()
      if (turnOn && !headless) {
        throw new Error('scope_denied: turn plugins on in Quirky, Settings, Plugins')
      }
      const errors = turnOn ? await pluginSystemForRpc.turnOnSystem() : []
      return { enabled: pluginSystemForRpc.isSystemEnabled(), headless, errors }
    }
  }),
  defineMethod({
    name: 'plugins.grantProjects',
    permission: 'host-admin',
    params: PluginGrantProjectsParams,
    handler: async (params, context) => {
      requireLocalOwner(context)
      const service = requirePluginService()
      await service.whenReady()
      if (!pluginGrantsForRpc) {
        throw new Error('Plugin project grants are not available on this runtime')
      }
      await pluginGrantsForRpc(params.pluginKey, params.projectKeys)
      return listForRpc()
    }
  }),
  defineMethod({
    name: 'plugins.setEnabled',
    permission: 'host-admin',
    params: PluginSetEnabledParams,
    handler: async (params) => {
      const service = requirePluginService()
      await service.whenReady()
      if (!pluginEnablementForRpc) {
        throw new Error('Plugin enablement is not available on this runtime')
      }
      if (!params.enabled) {
        refuseWhilePluginAgentRuns({ pluginKey: params.pluginKey }, params.stopRunning)
      }
      await pluginEnablementForRpc(params.pluginKey, params.enabled)
      return listForRpc()
    }
  }),
  defineMethod({
    // Why: headless serve clients relay panel bridge requests over RPC, so
    // capability enforcement must live behind this method too, not only in
    // the desktop IPC handler.
    name: 'plugins.panelAction',
    permission: 'host-admin',
    // Why: raw admission must run before strict schema parsing so malformed
    // and oversized traffic cannot bypass the panel budget.
    params: PluginsPanelActionParams,
    handler: async (params, context) => {
      const service = requirePluginService()
      await service.whenReady('invocation')
      return {
        outcome: await service.panels.execute(
          bindRpcPanelOwner(service, context),
          params,
          context.caller
            ? { kind: context.caller.kind, subject: rpcCallerOperationKey(context.caller) }
            : undefined
        )
      }
    }
  }),
  defineMethod({
    name: 'plugins.readPanelEntry',
    permission: 'workspace',
    params: PluginReadPanelEntryParams,
    handler: async (params, context): Promise<PluginPanelEntry | null> => {
      const service = requirePluginService()
      await service.whenReady()
      const ownerKey = bindRpcPanelOwner(service, context)
      const entry = await service.panels.open(
        ownerKey,
        params.pluginKey,
        params.panelId,
        undefined,
        pluginClientApi(context)
      )
      if (context.signal?.aborted) {
        service.panels.revokeOwner(ownerKey)
        return null
      }
      return entry
    }
  }),
  defineMethod({
    name: 'plugins.tools',
    permission: 'workspace',
    params: PluginToolsParams,
    handler: async ({ pluginKey, generation, request }, context) => {
      const service = requirePluginService()
      await service.whenReady('invocation')
      const plugin = service.findValidPlugin(pluginKey)
      if (
        !context.caller ||
        context.caller.kind === 'avatar' ||
        !plugin?.manifest.contributes.tools ||
        plugin.generation !== generation
      ) {
        throw new Error('scope_denied')
      }
      return service.invokeCommand(
        pluginKey,
        plugin.manifest.contributes.tools,
        request,
        {
          kind: context.caller.kind,
          subject: rpcCallerOperationKey(context.caller)
        },
        context.caller.kind === 'local-cli' && request.method === 'call'
          ? () => context.runtime.verifiedTerminalAgent(context.orchestrationCompatibilityEvidence)
          : undefined,
        undefined,
        request.method === 'call' ? context.orchestrationCaller : undefined,
        request.method === 'call' ? loopWorkCauseFor(context) : undefined
      )
    }
  }),
  defineMethod({
    name: 'plugins.invokeCommand',
    permission: 'host-admin',
    params: PluginInvokeCommandParams,
    handler: async (params, context) => {
      if (context.caller?.kind === 'avatar') {
        throw new Error('scope_denied')
      }
      const service = requirePluginService()
      await service.whenReady('invocation')
      return service.invokeCommand(
        params.pluginKey,
        params.commandId,
        params.args,
        context.caller
          ? { kind: context.caller.kind, subject: rpcCallerOperationKey(context.caller) }
          : undefined,
        ...([undefined, undefined, undefined, loopWorkCauseFor(context)] as const)
      )
    }
  })
]
