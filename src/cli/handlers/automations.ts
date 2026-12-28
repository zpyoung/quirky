import type {
  Automation,
  AutomationCreateInput,
  AutomationRun,
  AutomationUpdateInput
} from '../../shared/automations-types'
import {
  buildWorkspaceRunContext,
  type WorkspaceRunContext
} from '../../shared/task-source-context'
import type {
  AutomationDestination,
  AutomationOwnerPrecondition
} from '../../shared/automation-owner-precondition'
import type { ProjectHostSetup } from '../../shared/project-types'
import type { CommandHandler } from '../dispatch'
import {
  formatAutomationList,
  formatAutomationRemoved,
  formatAutomationRun,
  formatAutomationRuns,
  formatAutomationRunsPage,
  formatAutomationShow,
  printResult,
  type AutomationShowPayload
} from '../format'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../flags'
import { resolveAutomationDestination } from '../automation-destination'
import {
  AUTOMATION_RUNS_PAGE_SIZE,
  automationRunsRpc,
  readAllAutomationRuns,
  readAutomationRunsPage
} from '../automation-runs-paging'
import {
  AUTOMATION_RUN_LAUNCH_REFUSED,
  awaitAutomationRunLaunch
} from '../automation-run-launch-wait'
import { RuntimeClientError } from '../runtime-client'
import { getOptionalWorktreeSelector, resolveCurrentWorktreeSelector } from '../selectors'
import {
  assertWorkspaceTargetFlagsCompatible,
  hasWorkspaceProjectTarget,
  resolveProjectCreateTarget
} from '../worktree-project-target'
import {
  getBaseBranchFlag,
  getEnabledFlag,
  getOptionalPromptFlag,
  getOptionalProviderFlag,
  getPromptFlag,
  getProviderFlag,
  getReuseSessionFlag,
  getScheduleFlag,
  getSourceContextFlag,
  getTimezoneFlag,
  getWorkspaceModeFlag
} from './automation-handler-flags'
import { getPrecheckFlag, readPrecheckFlags, resolvePrecheck } from './automation-precheck-flag'
import { getExtraAgentArgsFlag } from './automation-extra-agent-args-flag'
import { assertAutomationFieldsSupported } from './automation-host-support'
import { assertAutomationSetupMode, getAutomationSetupFlag } from './automation-setup-flag'
import { isPiBoltAutomationAgentId } from '../../shared/automation-agent-id'
import {
  assertAutomationLaunchOverridesRuntimeSupported,
  getAutomationLaunchOverridesForCreate,
  getAutomationLaunchOverridesForEdit,
  hasAutomationLaunchOverrideFlags,
  resetAutomationLaunchOverridesForAgentChange
} from './fork-automation-launch-settings/automation-launch-overrides'

type AutomationCreateParams = Omit<AutomationCreateInput, 'projectId' | 'timezone'> & {
  destination?: AutomationDestination
  repo?: string
  timezone?: string
  workspace?: string
}

type AutomationUpdateParams = AutomationUpdateInput & {
  repo?: string
  workspace?: string
}

async function resolveDefaultTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: Parameters<CommandHandler>[0]['client']
): Promise<{ repo?: string; workspace?: string; runContext?: WorkspaceRunContext }> {
  assertWorkspaceTargetFlagsCompatible(flags)
  const repo = getOptionalStringFlag(flags, 'repo')
  if (repo && getOptionalStringFlag(flags, 'workspace')) {
    throw new RuntimeClientError('invalid_argument', 'Use either --repo or --workspace, not both.')
  }
  if (hasWorkspaceProjectTarget(flags) && getOptionalStringFlag(flags, 'workspace')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --workspace or project target flags, not both.'
    )
  }
  const projectTarget = await resolveProjectCreateTarget(flags, client)
  if (projectTarget) {
    return {
      repo: projectTarget.repoSelector,
      runContext: buildAutomationRunContextFromSetup(projectTarget.setup)
    }
  }
  const workspace = await getOptionalWorktreeSelector(flags, 'workspace', cwd, client)
  if (repo || workspace) {
    return { repo, workspace }
  }
  if (client.isRemote) {
    return {}
  }
  try {
    return { workspace: await resolveCurrentWorktreeSelector(cwd, client) }
  } catch {
    return {}
  }
}

async function getExplicitTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: Parameters<CommandHandler>[0]['client']
): Promise<{ repo?: string; workspace?: string; runContext?: WorkspaceRunContext }> {
  assertWorkspaceTargetFlagsCompatible(flags)
  const repo = getOptionalStringFlag(flags, 'repo')
  if (repo && getOptionalStringFlag(flags, 'workspace')) {
    throw new RuntimeClientError('invalid_argument', 'Use either --repo or --workspace, not both.')
  }
  if (hasWorkspaceProjectTarget(flags) && getOptionalStringFlag(flags, 'workspace')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --workspace or project target flags, not both.'
    )
  }
  const projectTarget = await resolveProjectCreateTarget(flags, client)
  if (projectTarget) {
    return {
      repo: projectTarget.repoSelector,
      runContext: buildAutomationRunContextFromSetup(projectTarget.setup)
    }
  }
  const workspace = await getOptionalWorktreeSelector(flags, 'workspace', cwd, client)
  return { repo, workspace }
}

/**
 * Reads the record's current owner so the mutation that follows can name it.
 *
 * The CLI cannot project an owner itself — it has no SSH target registry — so it
 * asks the authority that stores the record. A host too old to answer sends
 * nothing, and that host has no fence to satisfy either.
 */
type AutomationShowResult = { automation: Automation; owner?: AutomationOwnerPrecondition }

async function resolveExpectedOwner(
  client: Parameters<CommandHandler>[0]['client'],
  id: string
): Promise<AutomationOwnerPrecondition | undefined> {
  const result = await client.call<AutomationShowPayload>('automation.show', { id })
  return result.result.owner
}

function buildAutomationRunContextFromSetup(setup: ProjectHostSetup): WorkspaceRunContext {
  const runContext = buildWorkspaceRunContext({
    projectId: setup.projectId,
    hostId: setup.hostId,
    projectHostSetupId: setup.id,
    repoId: setup.repoId,
    path: setup.path
  })
  if (!runContext) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Project host setup is missing automation run context fields: ${setup.id}`
    )
  }
  return runContext
}

export const AUTOMATION_HANDLERS: Record<string, CommandHandler> = {
  'automations list': async ({ client, json }) => {
    const result = await client.call<{ automations: Automation[] }>('automation.list')
    printResult(result, json, formatAutomationList)
  },
  'automations show': async ({ flags, client, json }) => {
    const result = await client.call<AutomationShowPayload>('automation.show', {
      id: getRequiredStringFlag(flags, 'id')
    })
    printResult(result, json, formatAutomationShow)
  },
  'automations create': async ({ flags, client, cwd, json }) => {
    const setupDecision = getAutomationSetupFlag(flags)
    const schedule = getScheduleFlag(flags, true)
    if (!schedule) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --trigger')
    }
    const target = await resolveDefaultTarget(flags, cwd, client)
    const sourceContext = getSourceContextFlag(flags)
    const agentId = getProviderFlag(flags)
    const launchOverrides = getAutomationLaunchOverridesForCreate(flags, agentId)
    const workspaceMode =
      getWorkspaceModeFlag(flags) ?? (target.workspace ? 'existing' : 'new_per_run')
    assertAutomationSetupMode(setupDecision, workspaceMode, flags)
    // Built before the destination read so a contradictory flag still fails without a runtime call.
    const create = {
      name: getRequiredStringFlag(flags, 'name'),
      prompt: getPromptFlag(flags),
      precheck: getPrecheckFlag(flags),
      agentId,
      // Pi-Bolt automations are chat automations: never a terminal launch, never a fallback.
      ...(isPiBoltAutomationAgentId(agentId) ? { launchSurface: 'chat' as const } : {}),
      extraAgentArgs: getExtraAgentArgsFlag(flags),
      ...(setupDecision !== undefined ? { setupDecision } : {}),
      ...(launchOverrides ? { launchOverrides } : {}),
      ...(target.runContext ? { runContext: target.runContext } : {}),
      ...(sourceContext !== undefined ? { sourceContext } : {}),
      repo: target.repo,
      workspace: target.workspace,
      workspaceMode,
      baseBranch: getBaseBranchFlag(flags) ?? undefined,
      reuseSession: getReuseSessionFlag(flags),
      timezone: getTimezoneFlag(flags),
      enabled: getEnabledFlag(flags),
      missedRunGraceMinutes: getOptionalPositiveIntegerFlag(flags, 'missed-run-grace-minutes'),
      ...schedule
    } satisfies AutomationCreateParams
    await assertAutomationFieldsSupported(client, create)
    await assertAutomationLaunchOverridesRuntimeSupported(client, flags)
    const destination = await resolveAutomationDestination(client, target)
    const result = await client.call<{ automation: Automation }>('automation.create', {
      ...create,
      ...(destination ? { destination } : {})
    })
    printResult(result, json, formatAutomationShow)
  },
  'automations edit': async ({ flags, client, cwd, json }) => {
    const setupDecision = getAutomationSetupFlag(flags)
    const target = await getExplicitTarget(flags, cwd, client)
    const schedule = getScheduleFlag(flags, false)
    const sourceContext = getSourceContextFlag(flags)
    const id = getRequiredStringFlag(flags, 'id')
    const agentId = getOptionalProviderFlag(flags)
    // Built before the owner read so a contradictory flag still fails without a runtime call.
    const precheckFlags = readPrecheckFlags(flags)
    const updates = {
      name: getOptionalStringFlag(flags, 'name'),
      prompt: getOptionalPromptFlag(flags),
      agentId,
      // Naming Pi-Bolt as the provider pairs it with a chat surface in the same edit, so the
      // stored record can never merge the plugin id onto a terminal surface.
      ...(agentId && isPiBoltAutomationAgentId(agentId) ? { launchSurface: 'chat' as const } : {}),
      extraAgentArgs: getExtraAgentArgsFlag(flags),
      ...(setupDecision !== undefined ? { setupDecision } : {}),
      ...(target.runContext ? { runContext: target.runContext } : {}),
      ...(sourceContext !== undefined ? { sourceContext } : {}),
      repo: target.repo,
      workspace: target.workspace,
      workspaceMode: getWorkspaceModeFlag(flags),
      baseBranch: getBaseBranchFlag(flags),
      reuseSession: getReuseSessionFlag(flags),
      timezone: getTimezoneFlag(flags),
      enabled: getEnabledFlag(flags),
      missedRunGraceMinutes: getOptionalPositiveIntegerFlag(flags, 'missed-run-grace-minutes'),
      ...schedule
    } satisfies AutomationUpdateParams
    await assertAutomationFieldsSupported(client, updates)
    const hasLaunchOverrideFlags = hasAutomationLaunchOverrideFlags(flags)
    // Why: the launch-override merge and the owner fence both need the saved record; read it once.
    let shown: AutomationShowResult | null = null
    const showAutomation = async (): Promise<AutomationShowResult> => {
      shown ??= (await client.call<AutomationShowResult>('automation.show', { id })).result
      return shown
    }
    let launchOverrides: AutomationUpdateInput['launchOverrides'] | undefined
    if (hasLaunchOverrideFlags || agentId) {
      if (hasLaunchOverrideFlags) {
        await assertAutomationLaunchOverridesRuntimeSupported(client, flags)
      }
      const current = (await showAutomation()).automation
      const agentChanged = Boolean(agentId && agentId !== current.agentId)
      const resetOverrides = agentChanged
        ? resetAutomationLaunchOverridesForAgentChange(current.launchOverrides)
        : undefined
      if (!hasLaunchOverrideFlags && resetOverrides !== undefined) {
        await assertAutomationLaunchOverridesRuntimeSupported(client, flags, true)
      }
      launchOverrides = hasLaunchOverrideFlags
        ? getAutomationLaunchOverridesForEdit({
            flags,
            agent: agentId ?? current.agentId,
            current:
              agentChanged && resetOverrides !== undefined
                ? resetOverrides
                : current.launchOverrides
          })
        : resetOverrides
    }
    const { owner: expectedOwner, automation: saved } = await showAutomation()
    const precheck = resolvePrecheck(precheckFlags, saved.precheck)
    assertAutomationSetupMode(
      setupDecision,
      updates.workspaceMode ?? (target.workspace ? 'existing' : saved.workspaceMode)
    )
    // Why: expectedOwner only fences the host the record is leaving; an edit that moves it needs the arrival fenced too.
    const destination = await resolveAutomationDestination(client, target)
    const result = await client.call<{ automation: Automation }>('automation.update', {
      id,
      ...(expectedOwner ? { expectedOwner } : {}),
      ...(destination ? { destination } : {}),
      // A setup choice that relies on the current mode must not land after a switch to existing.
      ...(setupDecision && !updates.workspaceMode ? { expectedWorkspaceMode: 'new_per_run' } : {}),
      updates: {
        ...updates,
        ...(precheck !== undefined ? { precheck } : {}),
        ...(launchOverrides !== undefined ? { launchOverrides } : {})
      } satisfies AutomationUpdateParams
    })
    printResult(result, json, formatAutomationShow)
  },
  'automations remove': async ({ flags, client, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
    const expectedOwner = await resolveExpectedOwner(client, id)
    const result = await client.call<{ removed: boolean; id: string }>('automation.delete', {
      id,
      ...(expectedOwner ? { expectedOwner } : {})
    })
    printResult(result, json, formatAutomationRemoved)
  },
  'automations run': async ({ flags, client, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
    const expectedOwner = await resolveExpectedOwner(client, id)
    const accepted = await client.call<{ run: AutomationRun }>('automation.runNow', {
      id,
      ...(expectedOwner ? { expectedOwner } : {})
    })
    const run = await awaitAutomationRunLaunch(client, accepted.result.run, expectedOwner)
    const result = { ...accepted, result: { ...accepted.result, run } }
    const environment =
      getOptionalStringFlag(flags, 'environment') ?? process.env.QUIRKY_ENVIRONMENT
    const preserveConnectionSettings = Boolean(
      (client.isRemote && !environment) || process.env.QUIRKY_USER_DATA_PATH
    )
    printResult(
      { ...result, result: { ...result.result, runId: result.result.run.id } },
      json,
      (value) => formatAutomationRun(value, { environment, preserveConnectionSettings })
    )
    if (AUTOMATION_RUN_LAUNCH_REFUSED.has(run.status)) {
      process.exitCode = 1
    }
  },
  'automations runs': async ({ flags, client, json }) => {
    const automationId = getOptionalStringFlag(flags, 'id')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const cursor = getOptionalStringFlag(flags, 'cursor')
    if (limit === undefined && cursor === undefined) {
      printResult(
        await readAllAutomationRuns(automationRunsRpc(client), automationId),
        json,
        formatAutomationRuns
      )
      return
    }
    const page = await readAutomationRunsPage(automationRunsRpc(client), {
      automationId,
      limit: limit ?? AUTOMATION_RUNS_PAGE_SIZE,
      cursor
    })
    printResult(
      { ...page, result: { runs: page.result.runs, nextCursor: page.result.nextCursor ?? null } },
      json,
      formatAutomationRunsPage
    )
  }
}
