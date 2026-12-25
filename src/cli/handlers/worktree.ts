import type {
  RuntimeWorktreeListResult,
  RuntimeWorktreePsResult,
  RuntimeWorktreeRecord,
  RuntimeWorktreeSetResult,
  RuntimeWorktreeCreateResult
} from '../../shared/runtime-types'
import type { CommandHandler } from '../dispatch'
import { getOptionalWorktreeArchiveFlag } from './worktree-archive-flag'
import { filterWorktreeRowsByTag } from '../worktree-tag-filter'
import { printHookWarning, printPreservedBranchWarning } from './worktree-removal-warnings'
import { requestWorktreeRemoval } from './worktree-removal-request'
import { refuseCurrentForRemoval } from './worktree-removal-current-refusal'
import { formatWorktreeList, formatWorktreePs, formatWorktreeShow, printResult } from '../format'
import {
  annotateOmittedHostScope,
  type WithAnnotatedHostScope
} from '../omitted-host-scope-selectors'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'
import { callWorkspaceView, describeMissingViewTags } from '../workspace-view-request'
import type { WorkspaceViewSummary } from '../../shared/workspace-view/workspace-view-listing'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../flags'
import {
  getOptionalWorktreeSelector,
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelection,
  resolveCurrentWorktreeSelector
} from '../selectors'
import type { HostScopedWorktreeSelection } from '../caller-host-worktree-selection'
import { resolveLiveCallerWorkspace } from '../caller-workspace'
import { worktreeIdsEqual } from '../../shared/worktree/id'
import { parseCliAgent, readCliAgentLaunch, type CliAgentChoice } from '../agent-launch-request'
import { createWorktreeWithAgent } from './worktree-create-agent-launch'
import { printLineageSummary } from './worktree-lineage-summary'
import { projectWorktreePsTerminalVerdict } from '../worktree-ps-terminal-verdict'
import {
  assertWorkspaceTargetFlagsCompatible,
  hasWorkspaceProjectTarget,
  getCreateRepoTarget
} from '../worktree-project-target'
import {
  assertWorktreeParentFlagsCompatible,
  getEnvParentWorkspace,
  resolveCreateParentSelector
} from './worktree-create-parent-selector'
import { getOptionalLinearIssueLinkFlag } from './worktree-linear-issue-link'
import { getOptionalWorktreeUnreadFlag } from './worktree-unread-flag'
import { getReviewTargetLinkFlags } from './worktree-review-link-flags'
import { withSetupDecisionRecovery } from './worktree-setup-decision-recovery'
import { assertGitLabLinkFlagProjectsMatch } from './worktree-gitlab-link-context'
import {
  assertReferenceWritesSupported,
  getCreateReferenceInputs,
  resolveReferenceInputs
} from '../reference-input'
import {
  confirmCreatedWorktreeTags,
  createTaggedWorktree,
  getCreateTagNames,
  requireTagSupport
} from '../worktree-create-tags'

function getOptionalStartupAgent(flags: Map<string, string | boolean>): CliAgentChoice | undefined {
  const agent = getPresentStringFlag(flags, 'agent')
  if (agent === undefined) {
    const needsAgent = ['prompt', 'model', 'effort', 'surface', 'engine', 'retry-launch'].find(
      (name) => flags.has(name)
    )
    if (needsAgent) {
      throw new RuntimeClientError('invalid_argument', `--${needsAgent} requires --agent`)
    }
    return undefined
  }
  return parseCliAgent(agent)
}

function getOptionalSetupDecision(
  flags: Map<string, string | boolean>
): 'run' | 'skip' | 'inherit' | undefined {
  const setup = getPresentStringFlag(flags, 'setup')
  if (setup !== undefined && setup !== 'run' && setup !== 'skip' && setup !== 'inherit') {
    throw new RuntimeClientError('invalid_argument', '--setup must be one of: run, skip, inherit')
  }
  if (flags.get('run-hooks') === true) {
    if (setup !== undefined && setup !== 'run') {
      throw new RuntimeClientError(
        'invalid_argument',
        'Choose either --run-hooks or --setup run, not contradictory setup flags.'
      )
    }
    return setup
  }
  return setup
}

type WorktreeListOutput = WithAnnotatedHostScope<RuntimeWorktreeListResult> & {
  view?: WorkspaceViewSummary
}

export const WORKTREE_HANDLERS: Record<string, CommandHandler> = {
  'worktree ps': async ({ flags, client, json }) => {
    const result = await client.call<WithAnnotatedHostScope<RuntimeWorktreePsResult>>(
      'worktree.ps',
      {
        limit: getOptionalPositiveIntegerFlag(flags, 'limit'),
        supportsChatProviderIdentity: true,
        ...(json && flags.has('agent-wait') ? { includeAgentWait: true } : {})
      }
    )
    await annotateOmittedHostScope(result.result)
    const worktrees = result.result.worktrees.map(projectWorktreePsTerminalVerdict)
    printResult({ ...result, result: { ...result.result, worktrees } }, json, () =>
      formatWorktreePs(result.result)
    )
  },
  'worktree list': async ({ flags, client, json }) => {
    const view = getPresentStringFlag(flags, 'view')
    const params = {
      repo: getOptionalStringFlag(flags, 'repo'),
      limit: getOptionalPositiveIntegerFlag(flags, 'limit')
    }
    const result: RuntimeRpcSuccess<WorktreeListOutput> =
      view === undefined
        ? await client.call<WorktreeListOutput>('worktree.list', params)
        : await callWorkspaceView<WorktreeListOutput>(client, 'workspaceView.worktrees', {
            ...params,
            view
          })
    if (result.result.view && !json) {
      for (const line of describeMissingViewTags(result.result.view)) {
        console.error(`note: ${line}`)
      }
    }
    await annotateOmittedHostScope(result.result)
    const tag = getOptionalStringFlag(flags, 'tag')
    if (tag !== undefined) {
      const { rows, hasOlderHostRows } = filterWorktreeRowsByTag(result.result.worktrees, tag)
      result.result = { ...result.result, worktrees: rows }
      if (hasOlderHostRows && !json) {
        console.error('note: some hosts do not support tags; their worktrees are excluded.')
      }
    }
    printResult(result, json, formatWorktreeList)
  },
  'worktree show': async ({ flags, client, cwd, json }) => {
    const result = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree: await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    })
    printResult(result, json, formatWorktreeShow)
  },
  'worktree current': async ({ client, cwd, json }) => {
    const result = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree: await resolveCurrentWorktreeSelector(cwd, client)
    })
    printResult(result, json, formatWorktreeShow)
  },
  'worktree create': async (context) => {
    const { flags, client, cwd, json, rawArgs } = context
    const referenceInputs = getCreateReferenceInputs(flags)
    const tags = getCreateTagNames(flags)
    assertWorktreeParentFlagsCompatible(flags)
    assertWorkspaceTargetFlagsCompatible(flags)
    const branchNameOverride = getPresentStringFlag(flags, 'branch')
    const reviewLinks = getReviewTargetLinkFlags(flags)
    const callerTerminalHandle =
      typeof process.env.QUIRKY_TERMINAL_HANDLE === 'string' &&
      process.env.QUIRKY_TERMINAL_HANDLE.length > 0
        ? process.env.QUIRKY_TERMINAL_HANDLE
        : undefined
    const explicitParent = await resolveCreateParentSelector(flags, cwd, client)
    const explicitParentWorktree = explicitParent.parentWorktree
    const explicitParentWorkspace = explicitParent.parentWorkspace
    const startupAgent = getOptionalStartupAgent(flags)
    // Read before any request, so a bad prompt, model or effort creates nothing.
    const agentLaunch = startupAgent
      ? readCliAgentLaunch(flags, startupAgent, { createsWorktree: true })
      : undefined
    const setupDecision = getOptionalSetupDecision(flags)
    const noParent = flags.get('no-parent') === true
    const envParentWorkspace =
      !noParent && !explicitParentWorkspace && !explicitParentWorktree
        ? getEnvParentWorkspace()
        : undefined
    let cwdParentWorktree: HostScopedWorktreeSelection | undefined
    const needsCwdRepoInference = !flags.has('repo') && !hasWorkspaceProjectTarget(flags)
    if (
      (!explicitParentWorktree && !explicitParentWorkspace && !noParent) ||
      needsCwdRepoInference
    ) {
      try {
        // Why: agent shells can lose QUIRKY_TERMINAL_HANDLE while still running
        // inside an Quirky worktree. Cwd keeps CLI-created children nestable and
        // lets create infer the repo for the common current-workspace case.
        cwdParentWorktree = await resolveCurrentWorktreeSelection(cwd, client, {
          inferRepo: needsCwdRepoInference,
          callerWorktreeId: process.env.QUIRKY_WORKTREE_ID
        })
      } catch (error) {
        if (error instanceof RuntimeClientError && error.code === 'selector_ambiguous') {
          throw error
        }
      }
    }
    const linearIssueLink = getOptionalLinearIssueLinkFlag(flags, 'linear-issue')
    const activate = flags.get('activate') === true || flags.get('run-hooks') === true
    const name = getRequiredStringFlag(flags, 'name')
    const repoTarget = {
      ...(await getCreateRepoTarget(flags, cwdParentWorktree, client)),
      ...(needsCwdRepoInference && cwdParentWorktree?.hostId && cwdParentWorktree.hostId !== 'local'
        ? { repoHostId: cwdParentWorktree.hostId }
        : {})
    }
    await assertGitLabLinkFlagProjectsMatch(flags, client, repoTarget)
    const linkedItems = referenceInputs
      ? await resolveReferenceInputs(context, referenceInputs)
      : undefined
    if (linkedItems) {
      await assertReferenceWritesSupported(client)
    }
    const tagHost = tags.length > 0 ? await requireTagSupport(client) : undefined
    const create = {
      // Older hosts drop `repoHostId` and keep refusing an id on several hosts, as before.
      ...repoTarget,
      name,
      displayName: name,
      displayNameKind: 'user',
      baseBranch: getOptionalStringFlag(flags, 'base-branch'),
      ...(branchNameOverride !== undefined ? { branchNameOverride } : {}),
      ...reviewLinks,
      ...linearIssueLink,
      ...(linkedItems ? { linkedItems } : {}),
      ...(tagHost ? { tags } : {}),
      comment: getOptionalStringFlag(flags, 'comment'),
      runHooks: flags.get('run-hooks') === true,
      activate,
      // CLI activation targets its runtime's desktop, never unrelated paired viewers.
      ...(activate ? { navigation: 'host' as const } : {}),
      ...(setupDecision ? { setupDecision } : {}),
      parentWorktree: explicitParentWorktree,
      ...(explicitParentWorkspace ? { parentWorkspace: explicitParentWorkspace } : {}),
      ...(envParentWorkspace ? { envParentWorkspace } : {}),
      ...(cwdParentWorktree && !cwdParentWorktree.parentAmbiguous
        ? { cwdParentWorktree: cwdParentWorktree.selector }
        : {}),
      noParent,
      callerTerminalHandle,
      // Why: marks the workspace as CLI-created so the sidebar can badge and
      // filter it. Sent on every `worktree create` — hand-typed or agent-run.
      cliProvenanceRequest: callerTerminalHandle ? { callerTerminalHandle } : {}
    }
    if (agentLaunch) {
      await createWorktreeWithAgent({
        client,
        flags,
        create,
        launch: agentLaunch,
        tags,
        json,
        rawArgs
      })
      return
    }
    const result = await withSetupDecisionRecovery(
      tagHost
        ? createTaggedWorktree(client, tagHost, { ...create, tags })
        : client.call<RuntimeWorktreeCreateResult>('worktree.create', create)
    )
    if (tagHost) {
      const { worktree } = result.result
      result.result.worktree = await confirmCreatedWorktreeTags(
        client,
        { worktreeId: worktree.id, worktree },
        tags
      )
    }
    printHookWarning(result.result, json)
    printLineageSummary(result.result, json)
    printResult(result, json, formatWorktreeShow)
  },
  'worktree set': async ({ flags, client, cwd, json }) => {
    assertWorktreeParentFlagsCompatible(
      flags,
      'Choose either --parent-worktree or --no-parent, not both.'
    )
    const isUnread = getOptionalWorktreeUnreadFlag(flags)
    const isArchived = getOptionalWorktreeArchiveFlag(flags)
    const addTags = getRepeatedStringFlag(flags, 'tag')
    const removeTags = getRepeatedStringFlag(flags, 'untag')
    const reviewLinks = getReviewTargetLinkFlags(flags, { nullable: true })
    const linearIssueLink = getOptionalLinearIssueLinkFlag(flags, 'linear-issue', {
      allowNull: true
    })
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    await assertGitLabLinkFlagProjectsMatch(flags, client, { worktree })
    const result = await client.call<RuntimeWorktreeSetResult>('worktree.set', {
      worktree,
      displayName: getOptionalStringFlagAllowingEmpty(flags, 'display-name'),
      ...reviewLinks,
      ...linearIssueLink,
      comment: getOptionalStringFlagAllowingEmpty(flags, 'comment'),
      workspaceStatus: getOptionalStringFlag(flags, 'workspace-status'),
      isUnread,
      isArchived,
      addTags: addTags.length > 0 ? addTags : undefined,
      removeTags: removeTags.length > 0 ? removeTags : undefined,
      parentWorktree: await getOptionalWorktreeSelector(flags, 'parent-worktree', cwd, client),
      noParent: flags.get('no-parent') === true
    })
    if (!json) {
      for (const warning of result.result.warnings ?? []) {
        console.error(`warning: ${typeof warning === 'string' ? warning : warning.message}`)
      }
    }
    printResult(result, json, formatWorktreeShow)
  },
  'worktree rm': async ({ flags, client, cwd, json }) => {
    await refuseCurrentForRemoval(flags, cwd, client)
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const resolved = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree
    })
    const hostId = resolved.result.worktree.hostId
    if (!hostId) {
      throw new RuntimeClientError(
        'worktree_host_unresolved',
        'Quirky cannot tell which host owns this workspace. Refresh projects and try again.'
      )
    }
    // Why (#19334): the waiver only ever applies to a hook that ran, so without --run-hooks it
    // silently does nothing. Rejecting it beats letting someone believe they waived something.
    if (flags.get('allow-failed-archive-hook') === true && flags.get('run-hooks') !== true) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--allow-failed-archive-hook waives a FAILED archive hook, but without --run-hooks no hook runs at all. Pass --run-hooks too, or drop the waiver.'
      )
    }
    const caller = await resolveLiveCallerWorkspace(client)
    if (
      caller?.hostId === hostId &&
      worktreeIdsEqual(caller.worktreeId, resolved.result.worktree.id)
    ) {
      throw new RuntimeClientError(
        caller.kind === 'terminal'
          ? 'caller_terminal_in_target_workspace'
          : 'caller_session_in_target_workspace',
        `quirky worktree rm would stop the ${caller.kind} running it (${caller.handle}). Nothing was removed.`,
        { nextSteps: ['Run the same command from another workspace.'] }
      )
    }
    const result = await requestWorktreeRemoval(client, {
      worktree,
      hostId,
      force: flags.get('force') === true,
      runHooks: flags.get('run-hooks') === true,
      allowFailedArchiveHook: flags.get('allow-failed-archive-hook') === true
    })
    printHookWarning(result.result, json)
    printPreservedBranchWarning(result.result, json)
    printResult(result, json, (value) =>
      value.removing
        ? 'removed: false\nQuirky is still deleting the checkout in the background.'
        : `removed: ${value.removed}`
    )
  }
}
