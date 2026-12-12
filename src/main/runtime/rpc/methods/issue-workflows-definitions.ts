import { IssuesError } from '../../../../shared/issues/issues-error'
import type {
  CapSummary,
  WorkflowDetail
} from '../../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowProblem } from '../../../../shared/issues/workflows/workflow-types'
import {
  ISSUE_WORKFLOWS_RPC_METHOD as METHOD,
  IssueWorkflowGetParamsSchema,
  IssueWorkflowListParamsSchema,
  IssueWorkflowMatchesParamsSchema,
  IssueWorkflowPreviewParamsSchema,
  IssueWorkflowRefParamsSchema,
  IssueWorkflowReorderParamsSchema,
  IssueWorkflowReviewParamsSchema,
  IssueWorkflowSaveParamsSchema,
  IssueWorkflowSetEnabledParamsSchema,
  IssueWorkflowSettingsSetParamsSchema,
  IssueWorkflowTestParamsSchema,
  IssueWorkflowValidateParamsSchema
} from '../../../../shared/rpc-contract/issue-workflows-params'
import {
  readWorkflowBySlug,
  type WorkflowRow
} from '../../../issues/workflows/workflow-definitions'
import { buildWorkflowSummary } from '../../../issues/workflows/workflow-detail-views'
import type { IssueWorkflowEngine } from '../../../issues/workflows/workflow-engine'
import { defineMethod } from '../core'
import {
  isPersonCall,
  requirePerson,
  resolveProjectIssue,
  resolveWorkflow,
  reviewerFor,
  workflowHost
} from './issue-workflows-caller'
import {
  currentMatches,
  listWorkflowSummaries,
  runnableRevision,
  workflowDetailAtRevision
} from './issue-workflows-reads'

const DRAFT_SLUG = 'draft'
const NO_ISSUE = 'validation-only'

function isProblem(value: unknown): value is WorkflowProblem {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    'message' in value &&
    typeof value.message === 'string'
  )
}

/**
 * The problems a save of this text would be refused for, found without saving anything. The dry
 * run reads the draft the way a save does and only then looks the issue up, so a missing issue
 * means the text passed.
 */
async function draftProblems(
  engine: IssueWorkflowEngine,
  projectKey: string,
  slug: string,
  yaml: string
): Promise<WorkflowProblem[]> {
  try {
    await engine.testWorkflow({ projectKey, slug, yaml, issueUid: NO_ISSUE })
  } catch (error) {
    if (error instanceof IssuesError && error.code === 'invalid_argument') {
      const problems = error.details?.problems
      return Array.isArray(problems) ? problems.filter(isProblem) : []
    }
    if (error instanceof IssuesError && error.code === 'not_found') {
      return []
    }
    throw error
  }
  return []
}

/** The workflow as it is being edited: the file's text when the file does not validate, else the live revision. */
async function workingCopy(
  engine: IssueWorkflowEngine,
  workflow: WorkflowRow
): Promise<WorkflowDetail> {
  const detail = engine.revisions.detail(workflow.uid)
  if (detail.fileState !== 'invalid') {
    return detail
  }
  const text = await engine.fileStore?.readText(workflow.projectKey, workflow.slug)
  return text === null || text === undefined ? detail : { ...detail, yaml: text }
}

function capSummaryFor(engine: IssueWorkflowEngine, workflowUid: string): CapSummary {
  const summary = buildWorkflowSummary(engine.readConnection(), workflowUid, engine.now())
  const host = engine.hostSettings()
  return {
    workflowActive: summary.active,
    workflowMax: summary.maxActive,
    hostActive: host.activeOnHost,
    hostMax: host.hostMaxActive
  }
}

/**
 * Who may do what: a person's save goes live at once, an agent's enable or save to an enabled
 * workflow becomes a proposal, and only a person reviews a proposal or touches the spend controls.
 */
export const ISSUE_WORKFLOW_DEFINITION_METHODS = [
  defineMethod({
    name: METHOD.list,
    permission: 'workspace',
    params: IssueWorkflowListParamsSchema,
    handler: async (params, { runtime }) => {
      const host = workflowHost(runtime)
      const keys = await host.service.resolveProjectKeys(params.target)
      return {
        workflows: listWorkflowSummaries(
          host.engine.readConnection(),
          keys,
          params.archived === true,
          host.engine.now()
        ),
        settings: host.engine.hostSettings()
      }
    }
  }),
  defineMethod({
    name: METHOD.get,
    permission: 'workspace',
    params: IssueWorkflowGetParamsSchema,
    handler: async (params, { runtime }) => {
      const host = workflowHost(runtime)
      const { workflow } = await resolveWorkflow(host, params.target, params.workflow)
      if (params.rev !== undefined) {
        return {
          workflow: workflowDetailAtRevision(
            host.engine.readConnection(),
            workflow.uid,
            params.rev,
            host.engine.now()
          )
        }
      }
      return { workflow: await workingCopy(host.engine, workflow) }
    }
  }),
  defineMethod({
    name: METHOD.validate,
    permission: 'workspace',
    params: IssueWorkflowValidateParamsSchema,
    handler: async (params, { runtime }) => {
      const host = workflowHost(runtime)
      const projectKey = await host.service.resolveProjectKey(params.target)
      return {
        problems: await draftProblems(
          host.engine,
          projectKey,
          params.workflow ?? DRAFT_SLUG,
          params.yaml
        )
      }
    }
  }),
  defineMethod({
    name: METHOD.save,
    permission: 'workspace',
    params: IssueWorkflowSaveParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const projectKey = await host.service.resolveProjectKey(params.target)
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      const slug = params.workflow ?? null
      if (slug !== null && params.ifRevision !== undefined) {
        const existing = readWorkflowBySlug(host.engine.readConnection(), projectKey, slug)
        if (existing && existing.liveRev !== params.ifRevision) {
          throw new IssuesError('conflict', 'The workflow changed since you opened it', {
            reason: 'stale_revision',
            liveRev: existing.liveRev
          })
        }
      }
      const byUser = isPersonCall(ctx)
      return host.engine.revisions.saveWorkflow(
        { projectKey, slug, yaml: params.yaml, source: byUser ? 'editor' : 'cli', byUser },
        actor
      )
    }
  }),
  defineMethod({
    name: METHOD.setEnabled,
    permission: 'workspace',
    params: IssueWorkflowSetEnabledParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const { workflow } = await resolveWorkflow(host, params.target, params.workflow)
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return host.engine.revisions.setEnabled(
        { workflowUid: workflow.uid, enabled: params.enabled, byUser: isPersonCall(ctx) },
        actor
      )
    }
  }),
  defineMethod({
    name: METHOD.reorder,
    permission: 'workspace',
    params: IssueWorkflowReorderParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const projectKey = await host.service.resolveProjectKey(params.target)
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      host.engine.revisions.reorder({ projectKey, slugs: params.workflows }, actor)
      return {
        workflows: listWorkflowSummaries(
          host.engine.readConnection(),
          [projectKey],
          false,
          host.engine.now()
        )
      }
    }
  }),
  defineMethod({
    name: METHOD.review,
    permission: 'workspace',
    params: IssueWorkflowReviewParamsSchema,
    handler: async (params, ctx) => {
      const reviewer = reviewerFor(ctx)
      const host = workflowHost(ctx.runtime)
      const { workflow } = await resolveWorkflow(host, params.target, params.workflow)
      return {
        workflow: host.engine.revisions.reviewRevision(
          {
            workflowUid: workflow.uid,
            rev: params.rev,
            contentHash: params.contentHash,
            decision: params.decision
          },
          reviewer
        )
      }
    }
  }),
  defineMethod({
    name: METHOD.archive,
    permission: 'workspace',
    params: IssueWorkflowRefParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const { workflow } = await resolveWorkflow(host, params.target, params.workflow)
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return host.engine.revisions.setArchived(
        { workflowUid: workflow.uid, archived: true, byUser: isPersonCall(ctx) },
        actor
      )
    }
  }),
  defineMethod({
    name: METHOD.restore,
    permission: 'workspace',
    params: IssueWorkflowRefParamsSchema,
    handler: async (params, ctx) => {
      const host = workflowHost(ctx.runtime)
      const { workflow } = await resolveWorkflow(host, params.target, params.workflow)
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return host.engine.revisions.setArchived(
        { workflowUid: workflow.uid, archived: false, byUser: isPersonCall(ctx) },
        actor
      )
    }
  }),
  defineMethod({
    name: METHOD.restoreFile,
    permission: 'workspace',
    params: IssueWorkflowRefParamsSchema,
    handler: async (params, { runtime }) => {
      const host = workflowHost(runtime)
      const { workflow } = await resolveWorkflow(host, params.target, params.workflow)
      const files = host.engine.fileStore
      if (!files) {
        throw new IssuesError('unavailable', 'Workflow files are unavailable on this host')
      }
      await files.restore(workflow.uid)
      return { workflow: host.engine.revisions.detail(workflow.uid) }
    }
  }),
  defineMethod({
    name: METHOD.matches,
    permission: 'workspace',
    params: IssueWorkflowMatchesParamsSchema,
    handler: async (params, { runtime }) => {
      const host = workflowHost(runtime)
      const { workflow } = await resolveWorkflow(host, params.target, params.workflow)
      return currentMatches(host.engine.readConnection(), workflow, host.engine.now())
    }
  }),
  defineMethod({
    name: METHOD.preview,
    permission: 'workspace',
    params: IssueWorkflowPreviewParamsSchema,
    handler: async (params, { runtime }) => {
      const host = workflowHost(runtime)
      const { projectKey, workflow } = await resolveWorkflow(host, params.target, params.workflow)
      const workflowRev = runnableRevision(workflow)
      const db = host.engine.readConnection()
      const items = await host.engine.previewRuns({
        workflowUid: workflow.uid,
        issueUids: params.issues.map((id) => resolveProjectIssue(db, id, projectKey))
      })
      return {
        workflowRev,
        items,
        capSummary: capSummaryFor(host.engine, workflow.uid)
      }
    }
  }),
  defineMethod({
    name: METHOD.test,
    permission: 'workspace',
    params: IssueWorkflowTestParamsSchema,
    handler: async (params, { runtime }) => {
      const host = workflowHost(runtime)
      const projectKey = await host.service.resolveProjectKey(params.target)
      return host.engine.testWorkflow({
        projectKey,
        slug: params.workflow,
        ...(params.yaml === undefined ? {} : { yaml: params.yaml }),
        issueUid: resolveProjectIssue(host.engine.readConnection(), params.issue, projectKey),
        ...(params.assume === undefined ? {} : { assume: params.assume })
      })
    }
  }),
  defineMethod({
    name: METHOD.settingsSet,
    permission: 'workspace',
    params: IssueWorkflowSettingsSetParamsSchema,
    handler: async (params, ctx) => {
      requirePerson(ctx, 'Only you can pause automation or change how much it runs at once.')
      const host = workflowHost(ctx.runtime)
      if (params.paused !== undefined) {
        const actor = await ctx.runtime.resolveIssueActor(ctx)
        await host.engine.setPaused(
          {
            paused: params.paused,
            ...(params.onResume === undefined ? {} : { onResume: params.onResume })
          },
          actor
        )
      }
      if (params.hostMaxActive !== undefined) {
        await host.engine.setHostMax(params.hostMaxActive)
      }
      return { settings: host.engine.hostSettings() }
    }
  })
]
