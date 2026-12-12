import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import type {
  JiraCreateIssueArgs,
  JiraCreateIssueResult,
  JiraUser
} from '../../../shared/jira-types'
import { JIRA_CREATE_TEXTAREA_RUNTIME_CAPABILITY } from '../../../shared/jira-detail-capabilities'
import { buildJiraCreateTextAdf } from '@/components/jira-create-adf'
import {
  JIRA_USER_FIELDS_RUNTIME_CAPABILITY,
  JIRA_USER_FIELDS_UPDATE_REQUIRED_MESSAGE
} from '../../../shared/protocol-version'
import {
  assertRuntimeEnvironmentCapability,
  callRuntimeRpc,
  runtimeEnvironmentSupportsCapability
} from './runtime-rpc-client'
import { isRuntimeProviderSearchQueryWithinLimit } from './runtime-provider-search-bounds'
import { getJiraRuntimeTarget, type RuntimeJiraSettings } from './runtime-jira-target'

export async function jiraCreateIssue(settings: RuntimeJiraSettings, args: JiraCreateIssueArgs) {
  return jiraCreateIssueForTarget(getJiraRuntimeTarget(settings), args)
}

export async function jiraCreateIssueForTarget(
  target: RuntimeClientTarget,
  args: JiraCreateIssueArgs
): Promise<JiraCreateIssueResult> {
  if (target.kind === 'environment' && (args.userFieldKeys?.length ?? 0) > 0) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      JIRA_USER_FIELDS_RUNTIME_CAPABILITY,
      JIRA_USER_FIELDS_UPDATE_REQUIRED_MESSAGE,
      30_000
    )
  }
  if (target.kind === 'local') {
    return window.api.jira.createIssue(args)
  }
  let payload = args
  if (
    args.textareaFieldKeys?.length &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      JIRA_CREATE_TEXTAREA_RUNTIME_CAPABILITY,
      30_000
    ))
  ) {
    // Old hosts only accept pre-shaped textarea values.
    const { textareaFieldKeys, ...legacy } = args
    const customFields = { ...legacy.customFields }
    for (const key of textareaFieldKeys) {
      const value = customFields[key]
      if (typeof value === 'string') {
        customFields[key] = buildJiraCreateTextAdf(value)
      }
    }
    payload = { ...legacy, customFields }
  }
  return callRuntimeRpc<JiraCreateIssueResult>(target, 'jira.createIssue', payload, {
    timeoutMs: 30_000
  })
}

export async function jiraListAssignableUsers(
  settings: RuntimeJiraSettings,
  key: string,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  return jiraListAssignableUsersForTarget(getJiraRuntimeTarget(settings), key, query, siteId)
}

export async function jiraListAssignableUsersForTarget(
  target: RuntimeClientTarget,
  key: string,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  if (!isRuntimeProviderSearchQueryWithinLimit(query)) {
    return []
  }
  const args = { key, query, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRuntimeRpc<JiraUser[]>(target, 'jira.listAssignableUsers', args, { timeoutMs: 30_000 })
    : window.api.jira.listAssignableUsers(args)
}

// Remote hosts lack project search; use their capability-gated site search.
export async function jiraListAssignableUsersForProject(
  settings: RuntimeJiraSettings,
  projectIdOrKey: string,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  if (!isRuntimeProviderSearchQueryWithinLimit(query)) {
    return []
  }
  const target = getJiraRuntimeTarget(settings)
  if (target.kind === 'environment') {
    return jiraSearchUsers(settings, query, siteId)
  }
  return window.api.jira.listAssignableUsersForProject({
    projectIdOrKey,
    query,
    siteId: siteId ?? undefined
  })
}

export async function jiraSearchUsers(
  settings: RuntimeJiraSettings,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  if (!isRuntimeProviderSearchQueryWithinLimit(query)) {
    return []
  }
  const target = getJiraRuntimeTarget(settings)
  if (
    target.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      JIRA_USER_FIELDS_RUNTIME_CAPABILITY,
      30_000
    ))
  ) {
    return []
  }
  const args = { query, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRuntimeRpc<JiraUser[]>(target, 'jira.searchUsers', args, { timeoutMs: 30_000 })
    : window.api.jira.searchUsers(args)
}
