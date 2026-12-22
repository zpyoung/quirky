import { translate } from '@/i18n/i18n'
import type {
  JiraIssueSummaryGenerationRequest,
  JiraIssueSummaryGenerationCancellation,
  JiraIssueSummaryGenerationResult
} from '../../../shared/jira-issue-summary-generation'
import { JIRA_ISSUE_SUMMARY_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'

export async function generateRuntimeJiraIssueSummary(
  target: RuntimeClientTarget,
  args: JiraIssueSummaryGenerationRequest,
  signal: AbortSignal
): Promise<JiraIssueSummaryGenerationResult> {
  const canceled = () => ({
    success: false as const,
    error: translate('components.jiraIssueTitleField.canceled', 'Generation canceled.'),
    canceled: true
  })
  if (target.kind === 'environment') {
    const supported = await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      JIRA_ISSUE_SUMMARY_RUNTIME_CAPABILITY
    )
    if (!supported && !signal.aborted) {
      return {
        success: false,
        error: translate(
          'components.jiraIssueTitleField.hostUpdateRequired',
          'Generating Jira titles requires a newer Quirky server. Update the Jira connection’s host and try again.'
        )
      }
    }
  }
  if (signal.aborted) {
    return canceled()
  }
  return callRuntimeRpc(target, 'jira.generateIssueSummary', args, { timeoutMs: 75_000, signal })
}

export async function cancelRuntimeJiraIssueSummary(
  target: RuntimeClientTarget,
  args: JiraIssueSummaryGenerationCancellation
): Promise<void> {
  await callRuntimeRpc(target, 'jira.cancelGenerateIssueSummary', args, { timeoutMs: 5_000 })
}
