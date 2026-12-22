import { rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import {
  githubPullRequestChecksSchema,
  githubPullRequestFileContentsSchema,
  hostedIssueCreatedSchema,
  linearIssueCreatedSchema,
  linearIssueUpdatedSchema,
  taskItemMutationSchema,
  taskMutationConfirmationSchema
} from './task-item-state-reply-schema'

// The rest of a task item's writes and the PR reads that go with them: creating an item, editing
// its metadata or state, reviewers, checks, file contents and viewed state, and merge. A mutation
// whose reply is lost stays a transport rejection on the promise, so the screen reports the drop
// rather than a failure the host never sent.
//
// Every reader here is checked, and each schema lives in task-item-state-reply-schema.ts with the
// consumer line behind every requirement. Nine of the writes share one reader because they share
// one reply convention; the acceptance and the name stay per operation, which is what a call site
// picks.

/**
 * One reader for the nine writes whose reply is a `{ ok, error }` envelope, not nine readers.
 *
 * The `ok === false` test and the `error` read are a single convention across both issue edits,
 * both pull/merge-request edits, both state toggles, the reviewer request, the checks rerun and
 * both merges — there is no input on which two of them would want different answers. Which
 * sentence a caller shows on a refusal stays the caller's, because each keeps its own fallback
 * copy.
 */
const taskItemMutationReader = rpcResultVariant('task-item-mutation', taskItemMutationSchema)

export const githubIssueCreate = rpcResultOrThrowMessage({
  name: 'github.create-issue',
  method: 'github.createIssue',
  read: rpcResultVariant('github-created-issue', hostedIssueCreatedSchema)
})

export const gitlabIssueCreate = rpcResultOrThrowMessage({
  name: 'gitlab.create-issue',
  method: 'gitlab.createIssue',
  read: rpcResultVariant('gitlab-created-issue', hostedIssueCreatedSchema)
})

/** The composer and the sub-issue field both create through this; each keeps its own copy. */
export const linearIssueCreate = rpcResultOrThrowMessage({
  name: 'linear.create-issue',
  method: 'linear.createIssue',
  read: rpcResultVariant('linear-created-issue', linearIssueCreatedSchema)
})

export const githubIssueUpdate = rpcResultOrThrowMessage({
  name: 'github.update-issue',
  method: 'github.updateIssue',
  read: taskItemMutationReader
})

export const githubPullRequestUpdate = rpcResultOrThrowMessage({
  name: 'github.update-pull-request',
  method: 'github.updatePR',
  read: taskItemMutationReader
})

export const githubPullRequestStateUpdate = rpcResultOrThrowMessage({
  name: 'github.update-pull-request-state',
  method: 'github.updatePRState',
  read: taskItemMutationReader
})

export const gitlabIssueUpdate = rpcResultOrThrowMessage({
  name: 'gitlab.update-issue',
  method: 'gitlab.updateIssue',
  read: taskItemMutationReader
})

export const gitlabMergeRequestUpdate = rpcResultOrThrowMessage({
  name: 'gitlab.update-merge-request',
  method: 'gitlab.updateMR',
  read: taskItemMutationReader
})

export const gitlabMergeRequestStateUpdate = rpcResultOrThrowMessage({
  name: 'gitlab.update-merge-request-state',
  method: 'gitlab.updateMRState',
  read: taskItemMutationReader
})

export const linearIssueUpdate = rpcResultOrThrowMessage({
  name: 'linear.update-issue',
  method: 'linear.updateIssue',
  read: rpcResultVariant('linear-updated-issue', linearIssueUpdatedSchema)
})

export const githubReviewerRequest = rpcResultOrThrowMessage({
  name: 'github.request-pr-reviewers',
  method: 'github.requestPRReviewers',
  read: taskItemMutationReader
})

/** Both readers of this reply require an array and raise their own copy otherwise. */
export const githubPullRequestChecksRead = rpcResultOrThrowMessage({
  name: 'github.pr-checks',
  method: 'github.prChecks',
  read: rpcResultVariant('github-pr-checks', githubPullRequestChecksSchema)
})

export const githubPullRequestChecksRerun = rpcResultOrThrowMessage({
  name: 'github.rerun-pr-checks',
  method: 'github.rerunPRChecks',
  read: taskItemMutationReader
})

export const githubPullRequestFileContentsRead = rpcResultOrThrowMessage({
  name: 'github.pr-file-contents',
  method: 'github.prFileContents',
  read: rpcResultVariant('github-pr-file-contents', githubPullRequestFileContentsSchema)
})

/** Syncing one file's viewed state. Like the thread toggle, the reply is `true` or nothing ran. */
export const githubPullRequestFileViewedWrite = rpcResultOrThrowMessage({
  name: 'github.set-pr-file-viewed',
  method: 'github.setPRFileViewed',
  read: rpcResultVariant('github-pr-file-viewed', taskMutationConfirmationSchema)
})

export const githubPullRequestMerge = rpcResultOrThrowMessage({
  name: 'github.merge-pull-request',
  method: 'github.mergePR',
  read: taskItemMutationReader
})

export const gitlabMergeRequestMerge = rpcResultOrThrowMessage({
  name: 'gitlab.merge-merge-request',
  method: 'gitlab.mergeMR',
  read: taskItemMutationReader
})
