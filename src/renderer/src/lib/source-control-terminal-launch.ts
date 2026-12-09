import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import type { AppState } from '@/store/types'
import { AGENT_LAUNCH_OVERRIDES_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'
import {
  resolveSourceControlTerminalArgs,
  type SourceControlTerminalSettings
} from '../../../shared/source-control-terminal-args'
import type { TuiAgent } from '../../../shared/tui-agent'
import type { AgentLaunchOptionSelection } from '../../../shared/fork-automation-launch-settings/agent-launch-overrides'

export async function resolveSourceControlWorkspaceTerminalArgs(args: {
  state: AppState
  worktreeId: string
  executionEnvironmentId?: string
  agent: TuiAgent
  agentArgs?: string | null
  launchOptions?: AgentLaunchOptionSelection | null
}): Promise<string | null | undefined> {
  const { state, worktreeId, agent, agentArgs, launchOptions } = args
  const defaults = state.settings?.agentLaunchDefaults?.[agent]
  const hasModelOptions = Boolean(
    launchOptions?.model ||
    launchOptions?.optionValues?.effort !== undefined ||
    defaults?.model ||
    defaults?.optionValues?.effort !== undefined
  )
  const permission = launchOptions?.optionValues?.permissionMode
  if (!hasModelOptions && permission === undefined) {
    return agentArgs
  }
  const environmentId =
    args.executionEnvironmentId ??
    runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
  if (!environmentId) {
    return resolveSourceControlTerminalArgs(agent, agentArgs, launchOptions, state.settings, true)
  }
  const supportsModelOptions =
    hasModelOptions &&
    (await runtimeEnvironmentSupportsCapability(
      environmentId,
      AGENT_LAUNCH_OVERRIDES_RUNTIME_CAPABILITY
    ).catch(() => false))
  const hostSettings =
    agentArgs === undefined && (supportsModelOptions || permission !== undefined)
      ? await callRuntimeRpc<{ settings: SourceControlTerminalSettings }>(
          { kind: 'environment', environmentId },
          'settings.get',
          undefined
        )
          .then(({ settings }) => settings)
          .catch(() => null)
      : null
  if (permission !== undefined && agentArgs === undefined && hostSettings === null) {
    throw new Error(
      'Could not read the workspace host’s agent arguments to apply this permission mode.'
    )
  }
  // Never replace a paired host's inherited arguments with this client's defaults.
  return resolveSourceControlTerminalArgs(
    agent,
    agentArgs,
    launchOptions,
    hostSettings,
    supportsModelOptions && (agentArgs !== undefined || hostSettings !== null)
  )
}
