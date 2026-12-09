import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun
} from '../../shared/workspace-cleanup-run'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { printResult } from '../format'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'
import {
  formatWorkspaceCleanupPreview,
  formatWorkspaceCleanupReport,
  formatWorkspaceCleanupRun,
  NO_WORKSPACE_CLEANUP_RULE_ON
} from '../workspace-cleanup-format'

// Preview reads Git for every workspace; a run also re-checks and removes each match before it answers.
const WORKSPACE_CLEANUP_EVALUATE_TIMEOUT_MS = 10 * 60_000

async function callWorkspaceCleanup<TResult>(
  client: HandlerContext['client'],
  method: 'workspaceCleanup.preview' | 'workspaceCleanup.runNow' | 'workspaceCleanup.report',
  params?: unknown
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(
      method,
      params,
      method === 'workspaceCleanup.report'
        ? undefined
        : { timeoutMs: WORKSPACE_CLEANUP_EVALUATE_TIMEOUT_MS }
    )
  } catch (error) {
    // Hosts from before cleanup commands answer a bare method_not_found.
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Quirky host does not support workspace cleanup commands yet. Update Quirky on that host.'
      )
    }
    if (
      error instanceof RuntimeClientError &&
      error.code === 'runtime_timeout' &&
      method === 'workspaceCleanup.runNow'
    ) {
      throw new RuntimeClientError(
        'runtime_timeout',
        'Timed out waiting for the cleanup run. It may still be going on the host; check `quirky workspace cleanup report`.'
      )
    }
    throw error
  }
}

export const WORKSPACE_CLEANUP_HANDLERS: Record<string, CommandHandler> = {
  'workspace cleanup preview': async ({ client, json }) => {
    printResult(
      await callWorkspaceCleanup<WorkspaceCleanupPreview>(client, 'workspaceCleanup.preview'),
      json,
      formatWorkspaceCleanupPreview
    )
  },
  'workspace cleanup run': async ({ client, json }) => {
    const response = await callWorkspaceCleanup<WorkspaceCleanupRun>(
      client,
      'workspaceCleanup.runNow',
      { trigger: 'cli' }
    )
    // A run with no rule on watches nothing, so its receipt is empty. The lookup only picks the wording,
    // so a failed one prints the receipt rather than discarding a run that finished.
    const rulesOff =
      !json &&
      response.result.rows.length === 0 &&
      !response.result.error &&
      (await callWorkspaceCleanup<WorkspaceCleanupReport>(client, 'workspaceCleanup.report').then(
        (report) => report.result.nextRunAt === null,
        () => false
      ))
    printResult(response, json, (run) =>
      rulesOff ? NO_WORKSPACE_CLEANUP_RULE_ON : formatWorkspaceCleanupRun(run)
    )
  },
  'workspace cleanup report': async ({ client, json }) => {
    printResult(
      await callWorkspaceCleanup<WorkspaceCleanupReport>(client, 'workspaceCleanup.report'),
      json,
      formatWorkspaceCleanupReport
    )
  }
}
