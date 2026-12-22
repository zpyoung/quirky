import { z } from 'zod'
import { rpcResultOrSkip, rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import {
  jiraCommentListSchema,
  jiraConnectionStatusSchema,
  jiraIssueListSchema,
  jiraIssueRowSchema
} from './jira-reply-schema'

export const jiraAccountConnect = rpcResultOrThrowMessage({
  name: 'jira.connect-account',
  method: 'jira.connect',
  read: rpcResultVariant(
    'jira-connect-result',
    z.discriminatedUnion('ok', [
      z.looseObject({ ok: z.literal(true) }),
      z.object({ ok: z.literal(false), error: z.string() })
    ])
  )
})

const jiraStatusReader = rpcResultVariant('jira-status', jiraConnectionStatusSchema)

export const jiraConnectionStatusRead = rpcResultOrThrowMessage({
  name: 'jira.connection-status',
  method: 'jira.status',
  read: jiraStatusReader
})

export const jiraConnectionStatusProbe = rpcResultOrSkip({
  name: 'jira.connection-status-or-skip',
  method: 'jira.status',
  read: jiraStatusReader
})

const jiraIssueListReader = rpcResultVariant('jira-issues', jiraIssueListSchema)

export const jiraIssueListRead = rpcResultOrThrowMessage({
  name: 'jira.issue-list',
  method: 'jira.listIssues',
  read: jiraIssueListReader
})

export const jiraIssueSearchRead = rpcResultOrThrowMessage({
  name: 'jira.issue-search',
  method: 'jira.searchIssues',
  read: jiraIssueListReader
})

export const jiraIssueRead = rpcResultOrThrowMessage({
  name: 'jira.issue',
  method: 'jira.getIssue',
  read: rpcResultVariant('jira-issue', jiraIssueRowSchema)
})

export const jiraIssueCommentsRead = rpcResultOrSkip({
  name: 'jira.issue-comments-or-skip',
  method: 'jira.issueComments',
  read: rpcResultVariant('jira-comments', jiraCommentListSchema)
})
