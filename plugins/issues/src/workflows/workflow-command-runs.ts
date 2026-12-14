import type { DatabaseSync } from 'node:sqlite'
import { IssuesError } from '../issues-error'
import {
  WORKFLOW_COMMAND as METHOD,
  IssueWorkflowRunsApproveParamsSchema,
  IssueWorkflowRunsCancelParamsSchema,
  IssueWorkflowRunsContinueParamsSchema,
  IssueWorkflowRunsDismissParamsSchema,
  IssueWorkflowRunsGetParamsSchema,
  IssueWorkflowRunsListParamsSchema,
  IssueWorkflowRunsReleaseParamsSchema,
  IssueWorkflowRunsRetryParamsSchema,
  IssueWorkflowRunsStartParamsSchema
} from './workflow-params'
import { findSubjectUid } from '../issues-lookup'
import { readText } from '../issues-row-mapping'
import { command } from './workflow-command'
import { resolveProjectIssue, resolveWorkflow } from './workflow-command'
import { recentWorkflowEvents } from './workflow-command-reads'

function workflowUidIn(db: DatabaseSync, projectKeys: string[], slug: string): string {
  const row = db
    .prepare(
      `SELECT uid FROM workflows
       WHERE slug = ? AND project_key IN (SELECT value FROM json_each(?))
       ORDER BY archived_at IS NOT NULL, rowid LIMIT 1`
    )
    .get(slug, JSON.stringify(projectKeys))
  if (!row) {
    throw new IssuesError('not_found', `No workflow named ${slug}`)
  }
  return readText(row, 'uid')
}

/** Runs are open to agents: an agent may approve a run, start one by hand, or cancel it. */
export const runCommands = [
  command({
    name: METHOD.runsList,
    params: IssueWorkflowRunsListParamsSchema,
    handler: async (params, host) => {
      const projectKeys = await host.service.resolveProjectKeys(params.target)
      const db = host.engine.readConnection()
      const workflowUid =
        params.workflow === undefined ? undefined : workflowUidIn(db, projectKeys, params.workflow)
      const issueUid =
        params.issue === undefined
          ? undefined
          : findSubjectUid(db, params.issue, projectKeys, 'issue')
      const limit = params.limit ?? 200
      const scope = { projectKeys, workflowUid, issueUid, limit: limit + 1 }
      const runs = host.engine.listRuns({
        ...scope,
        states: params.states,
        beforeRunId: params.beforeRunId
      })
      const recent = recentWorkflowEvents(db, { ...scope, beforeEventId: params.beforeEventId })
      return {
        runs: runs.slice(0, limit),
        recent: recent.slice(0, limit),
        beforeRunId: runs.length > limit ? runs[limit - 1].id : null,
        beforeEventId: recent.length > limit ? recent[limit - 1].id : null
      }
    }
  }),
  command({
    name: METHOD.runsGet,
    params: IssueWorkflowRunsGetParamsSchema,
    handler: (params, host) => ({ run: host.engine.getRun(params.runId) })
  }),
  command({
    name: METHOD.runsStart,
    params: IssueWorkflowRunsStartParamsSchema,
    handler: async (params, ctx) => {
      const host = ctx
      const { projectKey, workflow } = await resolveWorkflow(host, params.target, params.workflow)
      const actor = ctx.actor
      const db = host.engine.readConnection()
      const runs = await host.engine.startRuns(
        {
          workflowUid: workflow.uid,
          workflowRev: params.workflowRev,
          items: params.items.map((item) => ({
            issueUid: resolveProjectIssue(db, item.issue, projectKey),
            stepId: item.stepId,
            planHash: item.planHash
          }))
        },
        actor
      )
      return { runs }
    }
  }),
  command({
    name: METHOD.runsApprove,
    params: IssueWorkflowRunsApproveParamsSchema,
    handler: async (params, ctx) => {
      const host = ctx
      const actor = ctx.actor
      return { run: await host.engine.approve({ offerId: params.offerId }, actor) }
    }
  }),
  command({
    name: METHOD.runsDismiss,
    params: IssueWorkflowRunsDismissParamsSchema,
    handler: async (params, ctx) => {
      const host = ctx
      const actor = ctx.actor
      return {
        run: await host.engine.dismiss(
          {
            runId: params.runId,
            ...(params.offerId === undefined ? {} : { offerId: params.offerId })
          },
          actor
        )
      }
    }
  }),
  command({
    name: METHOD.runsRelease,
    params: IssueWorkflowRunsReleaseParamsSchema,
    handler: async (params, ctx) => {
      const host = ctx
      const actor = ctx.actor
      return { run: await host.engine.release(params, actor) }
    }
  }),
  command({
    name: METHOD.runsContinue,
    params: IssueWorkflowRunsContinueParamsSchema,
    handler: async (params, ctx) => {
      const host = ctx
      const actor = ctx.actor
      return { run: await host.engine.continueWait(params, actor) }
    }
  }),
  command({
    name: METHOD.runsRetry,
    params: IssueWorkflowRunsRetryParamsSchema,
    handler: async (params, ctx) => {
      const host = ctx
      const actor = ctx.actor
      return {
        run: await host.engine.retry(
          {
            runId: params.runId,
            ...(params.stepId === undefined ? {} : { stepId: params.stepId })
          },
          actor
        )
      }
    }
  }),
  command({
    name: METHOD.runsCancel,
    params: IssueWorkflowRunsCancelParamsSchema,
    handler: async (params, ctx) => {
      const host = ctx
      const actor = ctx.actor
      return host.engine.cancel(params, actor)
    }
  })
]
