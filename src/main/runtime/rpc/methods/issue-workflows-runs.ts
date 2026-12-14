import type Database from '../../../sqlite/sync-database'
import { IssuesError } from '../../../../shared/issues/issues-error'
import {
  ISSUE_WORKFLOWS_RPC_METHOD as METHOD,
  IssueWorkflowRunsApproveParamsSchema,
  IssueWorkflowRunsCancelParamsSchema,
  IssueWorkflowRunsContinueParamsSchema,
  IssueWorkflowRunsDismissParamsSchema,
  IssueWorkflowRunsGetParamsSchema,
  IssueWorkflowRunsListParamsSchema,
  IssueWorkflowRunsReleaseParamsSchema,
  IssueWorkflowRunsRetryParamsSchema,
  IssueWorkflowRunsStartParamsSchema
} from '../../../../shared/rpc-contract/issue-workflows-params'
import { findSubjectUid } from '../../../issues/issues-lookup'
import { readText } from '../../../issues/issues-row-mapping'
import { defineMethod } from '../core'
import { resolveProjectIssue, resolveWorkflow, workflowHost } from './issue-workflows-caller'
import { recentWorkflowEvents } from './issue-workflows-reads'

function workflowUidIn(db: Database.Database, projectKeys: string[], slug: string): string {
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
export const ISSUE_WORKFLOW_RUN_METHODS = [
  defineMethod({
    name: METHOD.runsList,
    permission: 'workspace',
    params: IssueWorkflowRunsListParamsSchema,
    handler: async (params, { runtime }) => {
      const host = workflowHost(runtime)
      const projectKeys = await host.service.resolveProjectKeys(params.target)
      const db = host.engine.readConnection()
      const workflowUid =
        params.workflow === undefined ? undefined : workflowUidIn(db, projectKeys, params.workflow)
      const issueUid =
        params.issue === undefined
          ? undefined
          : findSubjectUid(db, params.issue, projectKeys, 'issue')
      const scope = {
        projectKeys,
        ...(workflowUid === undefined ? {} : { workflowUid }),
        ...(issueUid === undefined ? {} : { issueUid }),
        ...(params.limit === undefined ? {} : { limit: params.limit })
      }
      return {
        runs: host.engine.listRuns({
          ...scope,
          ...(params.states === undefined ? {} : { states: params.states })
        }),
        recent: recentWorkflowEvents(db, {
          ...scope,
          ...(params.beforeEventId === undefined ? {} : { beforeEventId: params.beforeEventId })
        })
      }
    }
  }),
  defineMethod({
    name: METHOD.runsGet,
    permission: 'workspace',
    params: IssueWorkflowRunsGetParamsSchema,
    handler: (params, { runtime }) => ({ run: workflowHost(runtime).engine.getRun(params.runId) })
  }),
  defineMethod({
    name: METHOD.runsStart,
    permission: 'workspace',
    params: IssueWorkflowRunsStartParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const { projectKey, workflow } = await resolveWorkflow(host, params.target, params.workflow)
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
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
  defineMethod({
    name: METHOD.runsApprove,
    permission: 'workspace',
    params: IssueWorkflowRunsApproveParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const actor = await ctx.runtime.resolveIssueActor(ctx)
      return { run: await host.engine.approve({ offerId: params.offerId }, actor) }
    }
  }),
  defineMethod({
    name: METHOD.runsDismiss,
    permission: 'workspace',
    params: IssueWorkflowRunsDismissParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const actor = await ctx.runtime.resolveIssueActor(ctx)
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
  defineMethod({
    name: METHOD.runsRelease,
    permission: 'workspace',
    params: IssueWorkflowRunsReleaseParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const actor = await ctx.runtime.resolveIssueActor(ctx)
      return { run: await host.engine.release(params, actor) }
    }
  }),
  defineMethod({
    name: METHOD.runsContinue,
    permission: 'workspace',
    params: IssueWorkflowRunsContinueParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const actor = await ctx.runtime.resolveIssueActor(ctx)
      return { run: await host.engine.continueWait(params, actor) }
    }
  }),
  defineMethod({
    name: METHOD.runsRetry,
    permission: 'workspace',
    params: IssueWorkflowRunsRetryParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const actor = await ctx.runtime.resolveIssueActor(ctx)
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
  defineMethod({
    name: METHOD.runsCancel,
    permission: 'workspace',
    params: IssueWorkflowRunsCancelParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const actor = await ctx.runtime.resolveIssueActor(ctx)
      return host.engine.cancel(params, actor)
    }
  })
]
