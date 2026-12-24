import type { AgentHookInstallStatus, AgentHookTarget } from '../../shared/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '../../shared/agent-status-hooks-setting'
import type { GlobalSettings } from '../../shared/global-settings-types'

type ReconcileSettings = Partial<
  Pick<GlobalSettings, 'agentCmdOverrides' | 'agentStatusHooksEnabled' | 'disabledTuiAgents'>
>

type ClaudeHookReconcileConfig = {
  getSettings: () => ReconcileSettings
  isQuitting: () => boolean
  readStatus?: () => AgentHookInstallStatus
  install?: (
    settings: ReconcileSettings,
    options: {
      agents: readonly AgentHookTarget[]
      shouldContinue: (agent: AgentHookTarget) => boolean
    }
  ) => Promise<unknown>
}

let config: ClaudeHookReconcileConfig | null = null
let running: Promise<void> | null = null

/** App start, after the startup install: lets later pane spawns repair ~/.claude/settings.json. */
export function startClaudeHookReconcile(next: ClaudeHookReconcileConfig | null): void {
  config = next
}

/**
 * A native pane spawned: puts back Quirky's Claude hooks when another app's installer removed some
 * of them, since Claude then reports a new prompt or tool call to that app only and its card goes idle.
 * Only a partial set is repaired; none at all is the user's or the off switch's choice.
 */
export function scheduleClaudeHookReconcile(): Promise<void> | null {
  if (!config || running) {
    return running
  }
  const current = config
  running = reconcileClaudeHooks(current)
    .catch((error: unknown) => {
      console.warn('[agent-hooks] failed to repair Claude hooks:', error)
    })
    .finally(() => {
      running = null
    })
  return running
}

async function reconcileClaudeHooks(current: ClaudeHookReconcileConfig): Promise<void> {
  const settings = current.getSettings()
  if (current.isQuitting() || !isAgentStatusHooksEnabledForAgent(settings, 'claude')) {
    return
  }
  // Why lazy: every pane spawn reaches this module, and the installers pull in each agent's hook service.
  const status = current.readStatus
    ? current.readStatus()
    : (await import('./hook-service')).claudeHookService.getStatus()
  if (status.state !== 'partial') {
    return
  }
  const controls = await import('../agent-hooks/managed-agent-hook-controls')
  await (current.install ?? controls.installManagedAgentHooks)(settings, {
    agents: ['claude'],
    shouldContinue: (agent) =>
      controls.shouldContinueManagedHookStartup(current.isQuitting(), current.getSettings(), agent)
  })
}
