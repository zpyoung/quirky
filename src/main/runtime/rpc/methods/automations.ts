import { AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import type { AutomationOwnerPrecondition } from '../../../../shared/automation-owner-precondition'
import { newChatPermissionModeForSettings } from '../../../../shared/agent-chat-permission-mode'
import { hasExtraAgentArgs } from '../../../../shared/automation-extra-agent-args'
import { inheritAgentLaunchOptions } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import {
  resolveTuiAgentLaunchArgs,
  resolveTuiAgentLaunchEnv,
  tuiAgentArgsBypassPermissions
} from '../../../../shared/tui-agent-launch-defaults'
import { YOLO_TUI_AGENT_ENV } from '../../../../shared/tui-agent-permissions'
import { remoteRpcContentBudget } from '../../../../shared/remote-rpc-content-budget'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import {
  assertRpcLaunchPermissionMode,
  isPairedLaunchCaller
} from '../agent-launch-permission-admission'
import { previewAutomationRunsPage } from './automation-runs-preview-page'
import {
  AutomationCreate,
  AutomationId,
  AutomationList,
  AutomationRuns,
  AutomationUpdate,
  automationUpdateScheduleInputError
} from '../../../../shared/rpc-contract/automation-params'

function mutationOwner(
  id: string,
  expectedOwner: AutomationOwnerPrecondition | undefined,
  context: RpcContext
): AutomationOwnerPrecondition | undefined {
  if (
    expectedOwner ||
    context.clientCapabilities === undefined ||
    context.clientCapabilities.includes(AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY)
  ) {
    return expectedOwner
  }
  // Legacy clients cannot echo owner metadata, so snapshot it at the RPC boundary.
  return context.runtime.automationOwnerPrecondition(id) ?? undefined
}

function assertMobileAutomationDefinitionEdit(context: RpcContext): void {
  if (context.clientKind === 'mobile') {
    throw new InvalidArgumentError('Create and delete automations on the desktop.')
  }
}

function assertPairedAutomationLaunch(
  context: RpcContext,
  id: string,
  expectedOwner: AutomationOwnerPrecondition | undefined
): void {
  const { runtime } = context
  const automation = runtime.showAutomation(id, expectedOwner)
  const settings = runtime.requireStore().getSettings()
  const { agentId, launchOverrides } = automation
  const mode = inheritAgentLaunchOptions(launchOverrides, settings.agentLaunchDefaults?.[agentId])
    ?.optionValues?.permissionMode
  const fallback =
    automation.launchSurface === 'chat'
      ? (newChatPermissionModeForSettings(agentId, settings) ?? undefined)
      : undefined
  assertRpcLaunchPermissionMode(context, mode ?? fallback)
  if (automation.launchSurface === 'chat') {
    return
  }
  const args = resolveTuiAgentLaunchArgs(agentId, settings.agentDefaultArgs)
  const env = resolveTuiAgentLaunchEnv(agentId, settings.agentDefaultEnv)
  const bypassEnv = YOLO_TUI_AGENT_ENV[agentId]
  if (
    automation.reuseSession ||
    hasExtraAgentArgs(automation.extraAgentArgs) ||
    settings.agentCmdOverrides?.[agentId]?.trim() ||
    tuiAgentArgsBypassPermissions(agentId, args, 'posix') ||
    (bypassEnv && Object.entries(bypassEnv).every(([key, value]) => env[key] === value))
  ) {
    throw new InvalidArgumentError('Run or enable this automation on the desktop.')
  }
}

export const AUTOMATION_METHODS = [
  defineMethod({
    name: 'automation.list',
    permission: 'workspace',
    params: AutomationList,
    // The projection retains `automations`, so old clients ignore the added owner metadata.
    handler: (params, { runtime }) => runtime.listAutomationsForScope(params)
  }),
  defineMethod({
    name: 'automation.show',
    permission: 'workspace',
    params: AutomationId,
    // Why: the owner rides along so a client that cannot project one itself — the
    // CLI — can echo it back on the mutation that follows. Optional: an older
    // host omits it, and an older client ignores it.
    handler: (params, { runtime }) => {
      const automation = runtime.showAutomation(params.id, params.expectedOwner)
      const owner = runtime.automationOwnerPrecondition(params.id)
      return owner ? { automation, owner } : { automation }
    }
  }),
  defineMethod({
    name: 'automation.create',
    permission: 'workspace',
    params: AutomationCreate,
    handler: async (params, context) => {
      assertMobileAutomationDefinitionEdit(context)
      assertRpcLaunchPermissionMode(context, params.launchOverrides?.optionValues?.permissionMode)
      return { automation: await context.runtime.createAutomation(params) }
    }
  }),
  defineMethod({
    name: 'automation.update',
    permission: 'workspace',
    params: AutomationUpdate,
    handler: async (params, context) => {
      if (
        context.clientKind === 'mobile' &&
        (!params.expectedOwner ||
          params.destination !== undefined ||
          params.expectedWorkspaceMode !== undefined ||
          params.updates.enabled === undefined ||
          Object.entries(params.updates).some(
            ([key, value]) => key !== 'enabled' && value !== undefined
          ))
      ) {
        throw new InvalidArgumentError('Mobile can only enable or pause a saved automation.')
      }
      assertRpcLaunchPermissionMode(
        context,
        params.updates.launchOverrides?.optionValues?.permissionMode
      )
      if (isPairedLaunchCaller(context) && params.updates.enabled === true) {
        assertPairedAutomationLaunch(context, params.id, params.expectedOwner)
      }
      const { rrule, timezone } = params.updates
      const scheduleError =
        rrule !== undefined || timezone !== undefined
          ? automationUpdateScheduleInputError(context.runtime.showAutomation(params.id), {
              rrule,
              timezone
            })
          : null
      if (scheduleError) {
        throw new InvalidArgumentError(scheduleError)
      }
      return {
        automation: await context.runtime.updateAutomation(params.id, params.updates, {
          expectedOwner: mutationOwner(params.id, params.expectedOwner, context),
          destination: params.destination,
          expectedWorkspaceMode: params.expectedWorkspaceMode
        })
      }
    }
  }),
  defineMethod({
    name: 'automation.delete',
    permission: 'workspace',
    params: AutomationId,
    handler: (params, context) => {
      assertMobileAutomationDefinitionEdit(context)
      return context.runtime.deleteAutomation(
        params.id,
        mutationOwner(params.id, params.expectedOwner, context)
      )
    }
  }),
  defineMethod({
    name: 'automation.runNow',
    permission: 'workspace',
    params: AutomationId,
    handler: async (params, context) => {
      if (context.clientKind === 'mobile' && !params.expectedOwner) {
        throw new InvalidArgumentError('Refresh this automation before running it.')
      }
      if (isPairedLaunchCaller(context)) {
        assertPairedAutomationLaunch(context, params.id, params.expectedOwner)
      }
      return {
        run: await context.runtime.runAutomationNow(
          params.id,
          mutationOwner(params.id, params.expectedOwner, context)
        )
      }
    }
  }),
  defineMethod({
    name: 'automation.runs',
    permission: 'workspace',
    params: AutomationRuns,
    handler: (params, { runtime, requestId }) => {
      if (params.runId !== undefined) {
        if (!params.automationId) {
          throw new Error('A run id requires an automation id.')
        }
        return {
          run: runtime.showAutomationRun(params.automationId, params.runId, params.expectedOwner)
        }
      }
      if (params.preview) {
        return previewAutomationRunsPage(
          runtime.listAutomationRunsPage(
            params.automationId,
            params.expectedOwner,
            params.limit,
            params.cursor
          ),
          remoteRpcContentBudget(requestId ?? '')
        )
      }
      if (params.limit !== undefined || params.cursor !== undefined) {
        return runtime.listAutomationRunsPage(
          params.automationId,
          params.expectedOwner,
          params.limit,
          params.cursor
        )
      }
      return { runs: runtime.listAutomationRuns(params.automationId, params.expectedOwner) }
    }
  })
]
