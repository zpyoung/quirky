import { foldLatinAccents } from '../../shared/latin-accent-folding'
import type { Automation, AutomationRun } from '../../shared/automations-types'
import { buildAutomationWorkspaceProvenance } from '../../shared/automation-workspace-provenance'
import type { Repo } from '../../shared/repo-types'
import { NO_SHARED_SETUP_APPROVAL_HASH } from '../../shared/quirky-hook-setup-config'
import { isTuiAgent } from '../../shared/tui-agent-config'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

type HeadlessAutomationRunForWorkspace = Pick<AutomationRun, 'id' | 'title' | 'scheduledFor'>
type RuntimeCreateManagedWorktreeArgs = Parameters<QuirkyRuntimeService['createManagedWorktree']>[0]

export function buildHeadlessAutomationWorkspaceName(
  runTitle: string,
  scheduledFor: number
): string {
  // Why: generated workspace names must stay deterministic and short enough for
  // cross-provider branch/path displays while still carrying the run timestamp.
  const slug = foldLatinAccents(runTitle)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
  const stamp = new Date(scheduledFor).toISOString().replace(/[-:]/g, '').slice(0, 13)
  return `auto-${slug || 'run'}-${stamp}`
}

export function buildHeadlessAutomationWorktreeCreateArgs({
  automation,
  run,
  repo,
  createdAt = Date.now()
}: {
  automation: Automation
  run: HeadlessAutomationRunForWorkspace
  repo: Repo
  createdAt?: number
}): RuntimeCreateManagedWorktreeArgs {
  const agentId = automation.agentId
  return {
    repoSelector: repo.id,
    name: buildHeadlessAutomationWorkspaceName(run.title, run.scheduledFor),
    baseBranch: automation.baseBranch ?? undefined,
    setupDecision: automation.setupDecision ?? 'skip',
    ...(automation.setupDecision === 'run'
      ? { approvedSetupHash: automation.approvedSetupHash ?? NO_SHARED_SETUP_APPROVAL_HASH }
      : {}),
    activate: false,
    // Pi-Bolt is a structured chat engine, not a terminal startup agent: its new-per-run
    // workspace is created agentless and the chat dispatcher launches it after.
    ...(isTuiAgent(agentId) ? { createdWithAgent: agentId } : {}),
    ...(automation.launchSurface === 'chat' || !isTuiAgent(agentId)
      ? {}
      : {
          startupAgent: agentId,
          startupLaunchOverrides: automation.launchOverrides ?? undefined,
          startupPrompt: automation.prompt,
          ...(automation.extraAgentArgs ? { startupExtraAgentArgs: automation.extraAgentArgs } : {})
        }),
    automationProvenance: buildAutomationWorkspaceProvenance(automation, run, repo, createdAt)
  }
}
