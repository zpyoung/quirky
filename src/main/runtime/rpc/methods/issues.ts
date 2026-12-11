import { defineMethod } from '../core'
import {
  DecisionCreateInputSchema,
  DecisionGetInputSchema,
  DecisionListInputSchema,
  DecisionUpdateInputSchema,
  IssueClaimInputSchema,
  IssueCommentInputSchema,
  IssueCreateInputSchema,
  IssueLabelListInputSchema,
  IssueLabelSetInputSchema,
  IssueLinkInputSchema,
  IssueListQuerySchema,
  IssueRefSchema,
  IssueRelateInputSchema,
  IssueSettingsGetInputSchema,
  IssueSettingsInputSchema,
  IssueStartWorkInputSchema,
  IssueSummaryQuerySchema,
  IssueTriageQuerySchema,
  IssueTriageSeenInputSchema,
  IssueUndoInputSchema,
  IssueUpdateInputSchema,
  IssueViewDeleteInputSchema,
  IssueViewListInputSchema,
  IssueViewSaveInputSchema,
  ISSUES_RPC_METHOD
} from '../../../../shared/rpc-contract/issues-params'
import { ISSUE_ATTACHMENT_METHODS, issueAttachmentOwner } from './issue-attachments'

/** Agents get full rights, so these methods carry no attestation; the actor is recorded instead. */
export const ISSUES_METHODS = [
  ...ISSUE_ATTACHMENT_METHODS,
  defineMethod({
    name: ISSUES_RPC_METHOD.list,
    permission: 'workspace',
    params: IssueListQuerySchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().list(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.get,
    permission: 'workspace',
    params: IssueRefSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().get(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.create,
    permission: 'workspace',
    params: IssueCreateInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.create(
        params,
        actor,
        params.attachmentIds ? issueAttachmentOwner(ctx) : undefined
      )
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.update,
    permission: 'workspace',
    params: IssueUpdateInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.update(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.comment,
    permission: 'workspace',
    params: IssueCommentInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.comment(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.relate,
    permission: 'workspace',
    params: IssueRelateInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.relate(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.link,
    permission: 'workspace',
    params: IssueLinkInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.link(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.startWork,
    permission: 'workspace',
    params: IssueStartWorkInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.startWork(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.claim,
    permission: 'workspace',
    params: IssueClaimInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.claim(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.triage,
    permission: 'workspace',
    params: IssueTriageQuerySchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().triage(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.triageSeen,
    permission: 'workspace',
    params: IssueTriageSeenInputSchema,
    handler: async (params, { runtime }) => {
      await runtime.requireIssuesService().markTriageSeen(params)
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.undo,
    permission: 'workspace',
    params: IssueUndoInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx)
      return service.undo(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.summary,
    permission: 'workspace',
    params: IssueSummaryQuerySchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().summary(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.settingsGet,
    permission: 'workspace',
    params: IssueSettingsGetInputSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().getSettings(params.projectKey)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.settingsSet,
    permission: 'workspace',
    params: IssueSettingsInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx)
      return service.setSettings(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.labelsList,
    permission: 'workspace',
    params: IssueLabelListInputSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().listLabels(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.labelsSet,
    permission: 'workspace',
    params: IssueLabelSetInputSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().setLabel(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.viewsList,
    permission: 'workspace',
    params: IssueViewListInputSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().listViews(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.viewsSave,
    permission: 'workspace',
    params: IssueViewSaveInputSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().saveView(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.viewsDelete,
    permission: 'workspace',
    params: IssueViewDeleteInputSchema,
    handler: async (params, { runtime }) => {
      await runtime.requireIssuesService().deleteView(params)
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.decisionsList,
    permission: 'workspace',
    params: DecisionListInputSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().listDecisions(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.decisionsGet,
    permission: 'workspace',
    params: DecisionGetInputSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().getDecision(params)
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.decisionsCreate,
    permission: 'workspace',
    params: DecisionCreateInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.createDecision(params, actor)
    }
  }),
  defineMethod({
    name: ISSUES_RPC_METHOD.decisionsUpdate,
    permission: 'workspace',
    params: DecisionUpdateInputSchema,
    handler: async (params, ctx) => {
      const service = ctx.runtime.requireIssuesService()
      const actor = await ctx.runtime.resolveIssueActor(ctx, params.target)
      return service.updateDecision(params, actor)
    }
  })
]
