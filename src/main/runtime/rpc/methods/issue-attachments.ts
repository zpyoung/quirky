import { IssuesError } from '../../../../shared/issues/issues-error'
import {
  ISSUES_ATTACHMENT_RPC_METHOD,
  IssueAttachmentAbortSchema,
  IssueAttachmentAppendSchema,
  IssueAttachmentCommitSchema,
  IssueAttachmentReadSchema,
  IssueAttachmentRemoveSchema,
  IssueAttachmentStartSchema
} from '../../../../shared/rpc-contract/issues-params'
import { defineMethod, type RpcContext } from '../core'
import { rpcCallerOperationKey } from '../rpc-caller-identity'

export function issueAttachmentOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new IssuesError('unavailable', 'Issue attachment uploads require an authenticated caller')
  }
  return rpcCallerOperationKey(caller)
}

export const ISSUE_ATTACHMENT_METHODS = [
  defineMethod({
    name: ISSUES_ATTACHMENT_RPC_METHOD.start,
    permission: 'workspace',
    params: IssueAttachmentStartSchema,
    handler: (params, ctx) =>
      ctx.runtime.requireIssuesService().beginAttachment(params, issueAttachmentOwner(ctx))
  }),
  defineMethod({
    name: ISSUES_ATTACHMENT_RPC_METHOD.append,
    permission: 'workspace',
    params: IssueAttachmentAppendSchema,
    handler: (params, ctx) => {
      ctx.runtime.requireIssuesService().appendAttachment(params, issueAttachmentOwner(ctx))
      return { ok: true }
    }
  }),
  defineMethod({
    name: ISSUES_ATTACHMENT_RPC_METHOD.abort,
    permission: 'workspace',
    params: IssueAttachmentAbortSchema,
    handler: (params, ctx) => {
      ctx.runtime
        .requireIssuesService()
        .abortAttachment(params.attachmentId, issueAttachmentOwner(ctx))
      return { ok: true }
    }
  }),
  defineMethod({
    name: ISSUES_ATTACHMENT_RPC_METHOD.commit,
    permission: 'workspace',
    params: IssueAttachmentCommitSchema,
    handler: (params, ctx) =>
      ctx.runtime.requireIssuesService().attachFiles(params, issueAttachmentOwner(ctx))
  }),
  defineMethod({
    name: ISSUES_ATTACHMENT_RPC_METHOD.read,
    permission: 'workspace',
    params: IssueAttachmentReadSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().readAttachment(params)
  }),
  defineMethod({
    name: ISSUES_ATTACHMENT_RPC_METHOD.remove,
    permission: 'workspace',
    params: IssueAttachmentRemoveSchema,
    handler: (params, { runtime }) => runtime.requireIssuesService().removeAttachment(params)
  })
]
