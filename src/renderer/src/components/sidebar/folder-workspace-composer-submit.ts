import { ensureAgentStartupInTerminal, type LinkedWorkItemSummary } from '@/lib/new-workspace'
import { seedNativeChatLaunchDraftForAgentTab } from '@/lib/agent-launch-prompt-delivery'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { buildAgentStartupPlan } from '@/lib/tui-agent-startup'
import { activateAndRevealFolderWorkspace } from '@/lib/worktree-activation'
import { shouldApplyWorkspaceSourceAutoName } from '../../../../shared/new-workspace/workspace-source'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import {
  agentLaunchOverridesToSessionOptionValues,
  type AgentLaunchOverrides,
  type AgentLaunchOptionSelection
} from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { resolveAgentPickerOverrides } from '../../../../shared/agent-launch-picker-defaults'
import { narrowStructuredLaunchSeedOptions } from '../../../../shared/native-chat-session-option-defaults'
import {
  holdStructuredLaunchPicksForRequest,
  dropStructuredLaunchPicksForRequest
} from '@/lib/structured-agent-session-launch-registry-request-picks'
import type { LaunchSource } from '../../../../shared/agent-kind'
import type { TaskSourceContext } from '../../../../shared/task-source-context'
import { folderWorkspaceToWorktree } from '../../../../shared/folder-workspace-worktree'
import { settleCreatedWorkspaceTags } from './worktree-tags/created-workspace-tags'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import {
  getLinkedItemDisplayName,
  toFolderWorkspaceLinkedTask
} from './folder-workspace-composer-helpers'
import { planAgentSessionLaunch } from '@/lib/agent-session-launch-plan'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/structured-agent-session-provisional-tab'
import { getNewWorkspaceProjectGroupHostId } from '@/lib/new-workspace-project-options'
import { useAppStore } from '@/store'
import {
  buildFolderWorkspaceLinkedStartupPlan,
  getFolderWorkspaceAgentLaunchFact,
  resolveFolderWorkspaceLaunchDraft
} from './folder-workspace-agent-startup'
import { tuiAgentToAgentKind } from '../../../../shared/agent-kind'

export {
  buildFolderWorkspaceLinkedStartupPlan,
  getFolderWorkspaceAgentLaunchFact,
  resolveFolderWorkspaceLaunchDraft
} from './folder-workspace-agent-startup'

type FolderWorkspaceCreateInput = {
  projectGroupId: string
  name: string
  connectionId?: string | null
  linkedTask: FolderWorkspace['linkedTask']
  linkedTaskSourceContext?: TaskSourceContext | null
  createdWithAgent?: TuiAgent
  pendingFirstAgentMessageRename?: boolean
  tags?: string[]
}

type SubmitFolderWorkspaceCreateParams = {
  projectGroup: ProjectGroup
  name: string
  lastAutoName: string
  linkedWorkItem: LinkedWorkItemSummary | null
  linkedTaskSourceContext?: TaskSourceContext | null
  note: string
  tags?: readonly string[]
  quickAgent: StructuredAgentId | null
  requestedSurface?: 'chat'
  launchOverrides?: AgentLaunchOverrides
  launchDefault?: AgentLaunchOptionSelection
  autoRenameBranchFromWork: boolean | undefined
  agentCmdOverrides: Record<string, string> | undefined
  agentArgs?: string | null
  agentEnv?: Record<string, string>
  isRemote?: boolean
  launchSource?: LaunchSource
  runtimeEnvironmentId?: string | null
  createFolderWorkspace: (input: FolderWorkspaceCreateInput) => Promise<FolderWorkspace | null>
  onOpenChange: (open: boolean) => void
}

export async function submitFolderWorkspaceCreate({
  projectGroup,
  name,
  lastAutoName,
  linkedWorkItem,
  linkedTaskSourceContext,
  note,
  tags = [],
  quickAgent,
  requestedSurface,
  launchOverrides,
  launchDefault,
  autoRenameBranchFromWork,
  agentCmdOverrides,
  agentArgs: configuredAgentArgs,
  agentEnv,
  launchSource = 'sidebar',
  runtimeEnvironmentId = null,
  createFolderWorkspace,
  onOpenChange
}: SubmitFolderWorkspaceCreateParams): Promise<boolean> {
  // Terminal startup and saved workspace metadata take a built-in agent; a plugin's is chat only.
  const terminalAgent = isTuiAgent(quickAgent) ? quickAgent : null
  const linkedName = linkedWorkItem ? getLinkedItemDisplayName(linkedWorkItem) : null
  const nameIsAutoManaged = shouldApplyWorkspaceSourceAutoName({
    currentName: name,
    lastAutoName,
    lookupTextIsQuery: !linkedWorkItem
  })
  const workspaceName =
    nameIsAutoManaged && linkedName
      ? linkedName
      : name.trim() || linkedName || `${projectGroup.name} workspace`
  const launchHost = getFolderWorkspaceAgentLaunchFact(useAppStore.getState(), projectGroup)
  if (terminalAgent && launchHost.kind === 'withheld') {
    throw new Error(launchHost.reason)
  }
  const launchPlatform = launchHost.kind === 'known' ? launchHost.platform : null
  // Why: an SSH folder group runs the plain `quirky` relay shim, so the Linux-only
  // `quirky-ide` rename must not be applied for remote launches.
  const launchIsRemote = Boolean(projectGroup.connectionId)
  const terminalOptions =
    requestedSurface === 'chat' || launchIsRemote
      ? undefined
      : resolveAgentPickerOverrides(launchDefault, launchOverrides)
  const sessionOptions = agentLaunchOverridesToSessionOptionValues(terminalOptions)
  const agentArgs = configuredAgentArgs
  const startupPlan =
    terminalAgent && launchPlatform && linkedWorkItem
      ? buildFolderWorkspaceLinkedStartupPlan({
          agent: terminalAgent,
          linkedWorkItem,
          note,
          agentCmdOverrides,
          agentArgs,
          agentEnv,
          sessionOptions,
          platform: launchPlatform,
          shell: undefined,
          isRemote: launchIsRemote
        })
      : terminalAgent && launchPlatform
        ? buildAgentStartupPlan({
            agent: terminalAgent,
            prompt: note,
            cmdOverrides: agentCmdOverrides ?? {},
            agentArgs,
            agentEnv,
            sessionOptions,
            ...(terminalOptions ? { includeSessionOptionCatalogDefaults: false } : {}),
            platform: launchPlatform,
            shell: undefined,
            isRemote: launchIsRemote,
            allowEmptyPromptLaunch: true
          })
        : null
  // Why: the argv-prefill plan carries the draft inside `launchCommand`, so
  // `startupPlan.draftPrompt` alone can't tell whether this launch has one.
  const launchDraftPrompt =
    quickAgent && linkedWorkItem ? resolveFolderWorkspaceLaunchDraft(linkedWorkItem, note) : null
  const plan = quickAgent
    ? planAgentSessionLaunch(useAppStore.getState(), {
        requestId: newAgentLaunchRequestId(),
        agent: quickAgent,
        ...(requestedSurface ? { requestedSurface } : {}),
        ...(requestedSurface === 'chat' && !(launchDraftPrompt ?? note).trim()
          ? { draft: true as const }
          : {}),
        workspace: {
          kind: 'folder',
          runtimeEnvironmentId,
          executionHostId: getNewWorkspaceProjectGroupHostId(projectGroup)
        },
        prompt: launchDraftPrompt ?? note,
        promptDelivery: launchDraftPrompt ? 'draft' : 'auto-submit'
      })
    : null
  const structuredLaunch = plan?.route === 'structured-native-chat'
  // Why: the pending badge should only appear when the submitted prompt can
  // actually produce the first agent message that names the workspace.
  const pendingFirstAgentMessageRename =
    autoRenameBranchFromWork === true &&
    !name.trim() &&
    !linkedWorkItem &&
    Boolean(terminalAgent) &&
    note.trim().length > 0

  const workspace = await createFolderWorkspace({
    projectGroupId: projectGroup.id,
    name: workspaceName,
    // Why: SSH folder groups must keep their target provenance even when the
    // focused runtime is local or another host.
    connectionId: projectGroup.connectionId ?? null,
    linkedTask: toFolderWorkspaceLinkedTask(linkedWorkItem),
    ...(linkedTaskSourceContext ? { linkedTaskSourceContext } : {}),
    ...(terminalAgent ? { createdWithAgent: terminalAgent } : {}),
    ...(pendingFirstAgentMessageRename ? { pendingFirstAgentMessageRename: true } : {}),
    ...(tags.length > 0 ? { tags: [...tags] } : {})
  })
  if (!workspace) {
    return false
  }
  if (tags.length > 0) {
    void settleCreatedWorkspaceTags(folderWorkspaceToWorktree(workspace), tags)
  }
  if (startupPlan && !startupPlan.launchToken) {
    // Why: delayed delivery must target the exact pane spawned from this queued
    // startup, so both halves share one renderer-session token.
    startupPlan.launchToken = createBrowserUuid()
  }

  const startup =
    terminalAgent && startupPlan
      ? {
          command: startupPlan.launchCommand,
          ...(startupPlan.env ? { env: startupPlan.env } : {}),
          launchConfig: startupPlan.launchConfig,
          ...(startupPlan.launchToken ? { launchToken: startupPlan.launchToken } : {}),
          launchAgent: terminalAgent,
          ...(startupPlan.draftPrompt ? { draftPrompt: startupPlan.draftPrompt } : {}),
          ...(startupPlan.startupCommandDelivery
            ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
            : {}),
          telemetry: {
            agent_kind: tuiAgentToAgentKind(terminalAgent),
            launch_source: launchSource,
            request_kind: 'new' as const
          }
        }
      : undefined
  onOpenChange(false)
  try {
    const activationHolder: {
      value: ReturnType<typeof activateAndRevealFolderWorkspace>
    } = { value: false }
    const revealWorkspace = (): boolean => {
      activationHolder.value = activateAndRevealFolderWorkspace(workspace.id, {
        agent: terminalAgent,
        ...(!structuredLaunch && startup ? { startup } : {}),
        ...(structuredLaunch ? { providesInitialSurface: true } : {}),
        runtimeEnvironmentId
      })
      return activationHolder.value !== false
    }
    const structuredLaunchAccepted = structuredLaunch
    if (plan?.route === 'structured-native-chat') {
      const picks = narrowStructuredLaunchSeedOptions(
        agentLaunchOverridesToSessionOptionValues(launchOverrides)
      )
      if (picks) {
        holdStructuredLaunchPicksForRequest(plan.requestId, picks)
      }
      const launch = beginStructuredAgentSessionProvisionalLaunch({
        plan,
        hooks: {},
        target: { worktreeId: folderWorkspaceKey(workspace.id) },
        beforeOpen: revealWorkspace
      })
      const release = () => dropStructuredLaunchPicksForRequest(plan.requestId)
      if (launch) {
        void launch.settlement.then(release, release)
      } else {
        release()
        revealWorkspace()
      }
    } else {
      revealWorkspace()
    }
    const activation = activationHolder.value
    if (
      !structuredLaunchAccepted &&
      terminalAgent &&
      startupPlan &&
      launchDraftPrompt &&
      activation !== false &&
      activation.primaryTabId
    ) {
      // Why: draft launch context reaches only the TUI input; seed the
      // chat-composer copy so it isn't invisible in the chat view.
      seedNativeChatLaunchDraftForAgentTab({
        tabId: activation.primaryTabId,
        agent: terminalAgent,
        text: launchDraftPrompt
      })
    }
    if (
      !structuredLaunchAccepted &&
      startupPlan &&
      (startupPlan.followupPrompt || startupPlan.draftPrompt) &&
      activation !== false
    ) {
      void ensureAgentStartupInTerminal({
        worktreeId: folderWorkspaceKey(workspace.id),
        primaryTabId: activation.primaryTabId,
        startup: startupPlan
      })
    }
  } catch (error) {
    // Why: creation already succeeded. Do not leave the completed create modal
    // open if the follow-up reveal/startup path hits a transient issue.
    console.error('Failed to activate folder workspace after create:', error)
  }
  return true
}
