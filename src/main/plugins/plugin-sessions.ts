import type {
  SessionInspectParams,
  SessionInspectResult,
  SessionLaunchParams,
  SessionLaunchResult,
  SessionSetTitleParams,
  SessionSetTitleResult,
  SessionStopParams,
  SessionStopResult
} from '../../shared/plugins/session-operations'
import {
  sessionInspectParams,
  sessionInspectResult,
  sessionLaunchParams,
  sessionLaunchResult,
  sessionSetTitleParams,
  sessionSetTitleResult,
  sessionStopParams,
  sessionStopResult
} from '../../shared/plugins/session-operations'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { approvedCatalog, type ProjectIdentities } from './plugin-project-scopes'

export type SessionsPort = {
  launch(pluginKey: string, params: SessionLaunchParams): Promise<SessionLaunchResult>
  stop(pluginKey: string, params: SessionStopParams): Promise<SessionStopResult>
  inspect(pluginKey: string, params: SessionInspectParams): Promise<SessionInspectResult>
  setTitle(pluginKey: string, params: SessionSetTitleParams): Promise<SessionSetTitleResult>
}

export type SessionOperationMethod =
  | 'sessions.launch'
  | 'sessions.stop'
  | 'sessions.inspect'
  | 'sessions.setTitle'

function hasSessionGrant(plugin: ValidDiscoveredPlugin, projectKey: string): boolean {
  return (
    plugin.manifest.requires?.sessions === 1 &&
    plugin.manifest.requires?.projects === 1 &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'sessions:manage') &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'projects:read') &&
    Boolean(plugin.projectScopes?.includes(projectKey))
  )
}

/** Dispatches a project-scoped sessions@1 operation with lease boundary and worker-cap checks. */
export async function dispatchScopedSessionOperation(
  plugin: ValidDiscoveredPlugin,
  method: SessionOperationMethod,
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: SessionsPort | undefined,
  leases: PluginExecutionLeaseRegistry,
  check: () => void
): Promise<unknown> {
  if (!port) {
    throw new Error('unsupported_contract')
  }
  switch (method) {
    case 'sessions.launch': {
      const params = sessionLaunchParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey) || !catalog) {
        throw new Error('scope_denied')
      }
      const approved = approvedCatalog(await catalog(), plugin.projectScopes ?? [])
      check()
      const knownWorkspace =
        approved.worktrees.some((wt) => wt.id === params.workspaceId) ||
        approved.folders.some((f) => f.id === params.workspaceId) ||
        params.workspaceId.startsWith(`${plugin.pluginKey}:`)
      if (!knownWorkspace) {
        throw new Error('scope_denied')
      }
      if (params.leaseId) {
        const leaseCheck = leases.authorizeWorkerStart(
          plugin.pluginKey,
          plugin.generation ?? '',
          params.projectKey,
          params.leaseId,
          params.workspaceId
        )
        if (!leaseCheck.ok) {
          return sessionLaunchResult.parse({
            status: 'refused',
            code: leaseCheck.code,
            reason: leaseCheck.reason
          })
        }
      }
      const res = await port.launch(plugin.pluginKey, params)
      check()
      const parsed = sessionLaunchResult.parse(res)
      if (parsed.status === 'started' && params.leaseId) {
        leases.trackWorkerSession(plugin.pluginKey, params.leaseId, parsed.sessionId)
      }
      return parsed
    }
    case 'sessions.stop': {
      const params = sessionStopParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.stop(plugin.pluginKey, params)
      check()
      leases.untrackWorkerSession(params.sessionId)
      return sessionStopResult.parse(res)
    }
    case 'sessions.inspect': {
      const params = sessionInspectParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.inspect(plugin.pluginKey, params)
      check()
      return sessionInspectResult.parse(res)
    }
    case 'sessions.setTitle': {
      const params = sessionSetTitleParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.setTitle(plugin.pluginKey, params)
      check()
      return sessionSetTitleResult.parse(res)
    }
  }
}
