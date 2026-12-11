import { z } from 'zod'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES
} from '../../../src/shared/issues/issue-types'
import { ISSUE_ATTACHMENT_MAX_BYTES } from '../../../src/shared/issues/issue-attachments'
import {
  ISSUES_ATTACHMENT_RPC_METHOD,
  ISSUES_RPC_METHOD
} from '../../../src/shared/rpc-contract/issues-params'
import { folderWorkspaceKey } from '../../../src/shared/workspace-scope'
import { defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcMethodName } from '../transport/rpc-params-contract'

const issueSummary = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(ISSUE_STATUSES),
  kind: z.enum(ISSUE_KINDS),
  priority: z.enum(ISSUE_PRIORITIES),
  revision: z.number()
})
export type MobileIssue = z.output<typeof issueSummary>

const issueDetail = issueSummary.extend({ description: z.string() })
const duplicate = issueSummary.pick({ id: true, title: true, status: true })
const activity = z.object({ id: z.string(), type: z.string(), body: z.string().optional() })
const issueAttachment = z.object({
  id: z.uuid(),
  name: z.string(),
  byteLength: z.number().int().min(0).max(ISSUE_ATTACHMENT_MAX_BYTES)
})

function operation<Method extends RpcMethodName, Schema extends z.ZodType>(
  method: Method,
  schema: Schema
) {
  return defineRpcOperation({
    name: `mobile.${method}`,
    method,
    acceptance: 'require-result-or-throw',
    barrier: 'on-settle',
    read: rpcResultVariant(method, schema)
  })
}

export const mobileIssueProjects = operation(
  'project.list',
  z
    .object({ projects: z.array(z.object({ id: z.string(), displayName: z.string() })) })
    .transform(({ projects }) =>
      projects.map(({ id, displayName }) => ({ value: `project:${id}`, label: displayName }))
    )
)
export const mobileIssueFolders = operation(
  'folderWorkspace.list',
  z
    .object({ folderWorkspaces: z.array(z.object({ id: z.string(), name: z.string() })) })
    .transform(({ folderWorkspaces }) =>
      folderWorkspaces.map(({ id, name }) => ({
        value: folderWorkspaceKey(id),
        label: name,
        subtitle: 'Folder workspace'
      }))
    )
)
export const mobileIssueList = operation(
  ISSUES_RPC_METHOD.list,
  z.object({ issues: z.array(issueSummary) }).transform(({ issues }) => issues)
)
export const mobileIssueGet = operation(
  ISSUES_RPC_METHOD.get,
  z.object({
    issue: issueDetail,
    activity: z.array(activity),
    attachments: z.array(issueAttachment).optional()
  })
)
export const mobileIssueCreate = operation(
  ISSUES_RPC_METHOD.create,
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('created'), issue: issueSummary }),
    z.object({ kind: z.literal('duplicates'), matches: z.array(z.object({ issue: duplicate })) })
  ])
)
export const mobileIssueTriage = operation(
  ISSUES_RPC_METHOD.triage,
  z.object({
    items: z.array(
      z.object({ issue: issueDetail, stale: z.boolean(), duplicateHint: z.array(duplicate) })
    ),
    changedByAgents: z.array(
      z.object({
        issue: issueSummary,
        activity: activity.extend({
          to: z.object({ status: z.enum(ISSUE_STATUSES) }).optional(),
          actor: z.object({ tool: z.string().optional() })
        })
      })
    )
  })
)
export const mobileIssueUpdate = operation(
  ISSUES_RPC_METHOD.update,
  z.object({ issue: issueSummary })
)
export const mobileIssueRelate = operation(
  ISSUES_RPC_METHOD.relate,
  z.object({ issue: issueSummary })
)
export const mobileIssueUndo = operation(ISSUES_RPC_METHOD.undo, z.object({ issue: issueSummary }))
export const mobileIssueTriageSeen = operation(
  ISSUES_RPC_METHOD.triageSeen,
  z.object({ ok: z.literal(true) })
)

export const mobileIssueAttachmentStart = operation(
  ISSUES_ATTACHMENT_RPC_METHOD.start,
  issueAttachment
)
export const mobileIssueAttachmentAppend = operation(
  ISSUES_ATTACHMENT_RPC_METHOD.append,
  z.object({ ok: z.literal(true) })
)
export const mobileIssueAttachmentAbort = operation(
  ISSUES_ATTACHMENT_RPC_METHOD.abort,
  z.object({ ok: z.literal(true) })
)
export const mobileIssueAttachmentCommit = operation(
  ISSUES_ATTACHMENT_RPC_METHOD.commit,
  z.object({ issue: issueSummary })
)
export const mobileIssueAttachmentRead = operation(
  ISSUES_ATTACHMENT_RPC_METHOD.read,
  z.object({
    contentBase64: z.string(),
    nextOffset: z.number().int().positive().nullable()
  })
)
