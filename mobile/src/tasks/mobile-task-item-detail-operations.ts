import { rpcResultOrSkip, rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import {
  githubAssignableUsersSchema,
  githubRepoLabelsSchema,
  githubWorkItemDetailSchema,
  gitlabWorkItemDetailSchema,
  linearIssueCommentsSchema,
  linearIssueSchema,
  linearTeamStatesSchema,
  linearTeamsSchema
} from './task-item-detail-reply-schema'

// What one task item's detail sheet reads: the provider's own detail payload, the Linear comment
// list beside it, and the label, assignee and workflow-state pickers the sheet opens. Each schema
// lives in task-item-detail-reply-schema.ts with the consumer line behind every requirement.

export const githubItemDetailRead = rpcResultOrThrowMessage({
  name: 'github.work-item-details',
  method: 'github.workItemDetails',
  read: rpcResultVariant('github-work-item-details', githubWorkItemDetailSchema)
})

export const gitlabItemDetailRead = rpcResultOrThrowMessage({
  name: 'gitlab.work-item-details',
  method: 'gitlab.workItemDetails',
  read: rpcResultVariant('gitlab-work-item-details', gitlabWorkItemDetailSchema)
})

/**
 * One Linear issue. The detail sheet and the sub-issue opener share it: both throw the host's
 * message on refusal and both treat an accepted `null` as "not found" with their own copy, which
 * is the fallback each keeps at its own site.
 */
export const linearIssueRead = rpcResultOrThrowMessage({
  name: 'linear.issue-detail',
  method: 'linear.getIssue',
  read: rpcResultVariant('linear-issue', linearIssueSchema)
})

/**
 * The comment list beside a Linear issue, asked in the same group as the issue itself. A refused
 * comment read leaves the sheet with no comments rather than failing it, so refusal is a skip —
 * which is exactly why the two legs of that group cannot share one policy.
 */
export const linearIssueCommentsRead = rpcResultOrSkip({
  name: 'linear.issue-comments-or-skip',
  method: 'linear.issueComments',
  read: rpcResultVariant('linear-issue-comments', linearIssueCommentsSchema)
})

export const githubRepoLabelListRead = rpcResultOrThrowMessage({
  name: 'github.repo-labels',
  method: 'github.listLabels',
  read: rpcResultVariant('github-labels', githubRepoLabelsSchema)
})

export const githubAssignableUserListRead = rpcResultOrThrowMessage({
  name: 'github.assignable-users',
  method: 'github.listAssignableUsers',
  read: rpcResultVariant('github-assignable-users', githubAssignableUsersSchema)
})

/**
 * A Linear team's workflow states, for the status picker. Advisory: a refusal empties the picker
 * rather than failing the sheet, so it is a skip.
 */
export const linearTeamStateListRead = rpcResultOrSkip({
  name: 'linear.team-states-or-skip',
  method: 'linear.teamStates',
  read: rpcResultVariant('linear-team-states', linearTeamStatesSchema)
})

/**
 * The composer's Linear team list, the first of two policies on this method. The composer empties
 * its picker on a refusal and stays open; hydration in mobile-task-list-operations.ts cannot
 * proceed without the list and surfaces the host's message. Both build their reader from
 * `linearTeamsSchema`, which is what keeps them agreeing about what a team row is; the reader
 * itself is a pure factory and there is nothing to share.
 */
export const linearComposerTeamListRead = rpcResultOrSkip({
  name: 'linear.composer-team-list-or-skip',
  method: 'linear.listTeams',
  read: rpcResultVariant('linear-teams', linearTeamsSchema)
})
