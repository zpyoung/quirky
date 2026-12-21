import type { JiraConnectionStatus, JiraIssue } from '../../../shared/jira-types'
import { callRuntimeRpc } from './runtime-rpc-client'
import { getJiraRuntimeTarget, type RuntimeJiraSettings } from './runtime-jira-target'
import { parseJiraConnectionStatus } from './runtime-jira-connection-status'

export async function jiraReadStatus(settings: RuntimeJiraSettings): Promise<JiraConnectionStatus> {
  const target = getJiraRuntimeTarget(settings)
  return parseJiraConnectionStatus(
    await callRuntimeRpc<unknown>(target, 'jira.readStatus', undefined, { timeoutMs: 15_000 })
  )
}

export async function jiraLookupIssueSummary(
  settings: RuntimeJiraSettings,
  key: string,
  siteId: string,
  signal?: AbortSignal
): Promise<JiraIssue | null> {
  const target = getJiraRuntimeTarget(settings)
  const args = { key, siteId }
  return callRuntimeRpc<JiraIssue | null>(target, 'jira.lookupIssueSummary', args, {
    timeoutMs: 30_000,
    signal
  })
}
