import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import type { AgentLaunchOptionSelection } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { resolveSourceControlWorkspaceTerminalArgs } from '@/lib/source-control-terminal-launch'
import { useAppStore } from '@/store'
import { launchAgentInNewTab } from '@/lib/launch-agent-in-new-tab'
import { chatLaunchRefusalText, launchChatInNewTab } from '@/lib/launch-chat-in-new-tab'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { Repo } from '../../../../shared/repo-types'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { LaunchSource } from '../../../../shared/agent-kind'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '../../../../shared/source-control-ai-actions'
import type { SourceControlAiWriteTarget } from '../../../../shared/source-control-ai-recipe-save'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { sourceControlActionRecipeMatchesTarget } from './source-control-action-recipe-match'
import { resolveSourceControlAgentSaveTarget } from './source-control-agent-action-dialog-support'

type RunSourceControlAgentActionStartArgs = {
  /** Null only when Pi-Bolt is selected and no terminal agent is retained. */
  selectedAgent: TuiAgent | null
  /**
   * Pi-Bolt has no terminal launch: the pick goes through the structured chat
   * route by its canonical plugin id, never through a retained terminal agent
   * (in particular never the stock `pi` TUI agent) and never through `onStart`.
   */
  selectedPiBolt?: boolean
  trimmedCommandInput: string
  agentArgs?: string
  /** False when the launch would be structured native chat, which reads no CLI arguments. */
  agentArgsApply: boolean
  launchOptions?: AgentLaunchOptionSelection
  commandTemplate: string
  saveTargetValue: string
  actionId: SourceControlLaunchActionId
  repoId?: string | null
  settings: GlobalSettings | null
  repo: Pick<Repo, 'id' | 'sourceControlAi'> | null
  worktreeId?: string | null
  groupId?: string | null
  promptDelivery: 'auto-submit' | 'draft' | 'submit-after-ready'
  launchPlatform?: NodeJS.Platform
  launchSource: LaunchSource
  onStart?: (args: {
    agent: TuiAgent
    commandInput: string
    /** Omitted when CLI arguments do not apply, so the launch resolves the global setting. */
    agentArgs?: string
    launchOptions: AgentLaunchOptionSelection
  }) => boolean | Promise<boolean>
  onSaveAgentDefault?: (
    target: SourceControlAiWriteTarget,
    actionId: SourceControlLaunchActionId,
    recipe: SourceControlActionRecipe
  ) => void | Promise<void>
  /**
   * Fires as soon as the agent tab/session is created, before deferred
   * submit-after-ready prompt delivery finishes. Reversible bookkeeping only —
   * irreversible side effects (posting host replies, resolving threads) belong in
   * onLaunched, which only fires once the prompt actually reached the agent.
   */
  onLaunchAccepted?: () => void
  /** Fires when a launch that already reported onLaunchAccepted failed to deliver its prompt. */
  onLaunchAborted?: () => void
  onLaunched?: () => void
  onClose: () => void
}

export async function runSourceControlAgentActionStart({
  selectedAgent,
  selectedPiBolt = false,
  trimmedCommandInput,
  agentArgs,
  agentArgsApply,
  launchOptions = {},
  commandTemplate,
  saveTargetValue,
  actionId,
  repoId,
  settings,
  repo,
  worktreeId,
  groupId,
  promptDelivery,
  launchPlatform,
  launchSource,
  onStart,
  onSaveAgentDefault,
  onLaunchAccepted,
  onLaunchAborted,
  onLaunched,
  onClose
}: RunSourceControlAgentActionStartArgs): Promise<boolean> {
  let launched = false
  let launchFailureNotified = false
  let launchAcceptedNotified = false
  // Why: `undefined` is what makes the launch fall back to the global Agents arguments;
  // an empty string would beat that fallback and silently suppress them.
  const launchAgentArgs = agentArgsApply ? agentArgs : undefined
  const notifyLaunchAccepted = (): void => {
    if (launchAcceptedNotified) {
      return
    }
    launchAcceptedNotified = true
    onLaunchAccepted?.()
  }
  const failLaunch = (): false => {
    if (launchAcceptedNotified) {
      onLaunchAborted?.()
    }
    if (!launchFailureNotified) {
      toast.error(
        translate(
          'auto.components.right.sidebar.SourceControlAgentActionDialog.8e856842d1',
          'Could not start the selected agent.'
        )
      )
    }
    return false
  }
  if (selectedPiBolt) {
    // Why: the chat route needs a real workspace and decides availability,
    // host capability and approval itself; refusing here must not fall back
    // to a terminal agent or to a caller-provided terminal `onStart`.
    if (!worktreeId || !trimmedCommandInput) {
      return failLaunch()
    }
    const outcome = await launchChatInNewTab({
      worktreeId,
      engine: PI_BOLT_AGENT_ID,
      // Why: structured options only; raw terminal arguments never reach a chat launch.
      ...(launchOptions.model || launchOptions.optionValues
        ? {
            launchOverrides: {
              ...(launchOptions.model ? { model: launchOptions.model } : {}),
              ...(launchOptions.optionValues ? { optionValues: launchOptions.optionValues } : {})
            }
          }
        : {}),
      prompt: trimmedCommandInput,
      groupId: groupId ?? worktreeId,
      promptDelivery,
      launchSource
    })
    if (outcome.kind === 'refused') {
      toast.error(chatLaunchRefusalText(outcome.reason))
      return false
    }
    notifyLaunchAccepted()
    const promptDeliveryResult = outcome.launch.promptDeliveryResult
    if (promptDeliveryResult) {
      try {
        const deliveryResult = await promptDeliveryResult
        if (!deliveryResult.delivered) {
          launchFailureNotified = deliveryResult.failureNotified
          return failLaunch()
        }
      } catch (error) {
        console.error('promptDeliveryResult rejected', error)
        return failLaunch()
      }
    }
    // Why: a Pi-Bolt pick is not a terminal recipe — the saved-recipe schema
    // stores terminal agents and CLI arguments, so nothing is saved for it.
    onLaunched?.()
    onClose()
    return true
  }
  if (!selectedAgent) {
    return false
  }
  if (onStart) {
    launched = await onStart({
      agent: selectedAgent,
      commandInput: trimmedCommandInput,
      agentArgs: launchAgentArgs,
      launchOptions
    })
    if (launched) {
      notifyLaunchAccepted()
    }
  } else if (worktreeId) {
    const terminalArgs = await resolveSourceControlWorkspaceTerminalArgs({
      state: useAppStore.getState(),
      worktreeId,
      agent: selectedAgent,
      agentArgs: launchAgentArgs,
      launchOptions
    })
    const result = launchAgentInNewTab({
      requestId: newAgentLaunchRequestId(),
      agent: selectedAgent,
      worktreeId,
      groupId: groupId ?? worktreeId,
      prompt: trimmedCommandInput,
      agentArgs: terminalArgs,
      promptDelivery,
      launchPlatform,
      launchSource
    })
    launched = Boolean(result)
    if (result?.surface.kind === 'local-terminal') {
      focusTerminalTabSurface(result.surface.tabId)
    }
    // Why: lets callers park launch-scoped state before submit-after-ready finishes
    // (can take tens of seconds); host mutations still wait for delivery below.
    if (launched) {
      notifyLaunchAccepted()
    }
    if (result?.promptDeliveryResult) {
      try {
        const deliveryResult = await result.promptDeliveryResult
        launched = deliveryResult.delivered
        launchFailureNotified = deliveryResult.failureNotified
      } catch (error) {
        console.error('promptDeliveryResult rejected', error)
        launched = false
      }
    }
  }
  if (!launched) {
    return failLaunch()
  }

  const saveTarget = resolveSourceControlAgentSaveTarget(saveTargetValue, repoId)
  const launchRecipe = {
    agentId: selectedAgent,
    commandInputTemplate: commandTemplate,
    ...(agentArgs !== undefined ? { agentArgs } : {}),
    ...(Object.keys(launchOptions).length > 0 ? { launchOptions } : {})
  }
  const launchRecipeAlreadySaved = Boolean(
    saveTarget &&
    sourceControlActionRecipeMatchesTarget({
      actionId,
      target: saveTarget,
      recipe: launchRecipe,
      settings,
      repo
    })
  )
  if (saveTarget && onSaveAgentDefault && !launchRecipeAlreadySaved) {
    try {
      await onSaveAgentDefault(saveTarget, actionId, launchRecipe)
    } catch (error) {
      // Why: the prompt already reached the agent; a failed recipe save must not strand the
      // caller's accepted-launch bookkeeping (neither onLaunched nor onLaunchAborted would fire).
      console.error('onSaveAgentDefault failed', error)
    }
  }
  onLaunched?.()
  onClose()
  return true
}
