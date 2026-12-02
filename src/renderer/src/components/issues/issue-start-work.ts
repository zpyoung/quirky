import { issueWorktreeName } from '../../../../shared/issues/issue-ids'
import type { IssueActivity, IssueRecord } from '../../../../shared/issues/issue-types'

export type IssueStartWorkMode = 'new-worktree' | 'existing-session'

/** Folder workspaces are not git repos, so they have no worktree to create. */
export function isFolderProjectKey(projectKey: string): boolean {
  return projectKey.startsWith('folder:')
}

export function issueStartWorkModes(projectKey: string): IssueStartWorkMode[] {
  return isFolderProjectKey(projectKey)
    ? ['existing-session']
    : ['new-worktree', 'existing-session']
}

export function suggestedIssueWorktreeName(issue: Pick<IssueRecord, 'id' | 'title'>): string {
  return issueWorktreeName(issue.id, issue.title)
}

/** The prompt an agent starts from: the issue, its location and comments, and how to link its PR. */
export function buildIssueStartPrompt(
  issue: Pick<IssueRecord, 'id' | 'title' | 'description' | 'location'>,
  comments: readonly Pick<IssueActivity, 'type' | 'body'>[]
): string {
  const parts = [`Work on ${issue.id}: ${issue.title}`]
  if (issue.description.trim()) {
    parts.push(issue.description.trim())
  }
  if (issue.location) {
    parts.push(
      `Location: ${issue.location.path}${issue.location.line ? `:${issue.location.line}` : ''}`
    )
  }
  const commentBodies = comments
    .filter((entry) => entry.type === 'comment' && entry.body?.trim())
    .map((entry) => `- ${entry.body?.trim()}`)
  if (commentBodies.length > 0) {
    parts.push(`Comments:\n${commentBodies.join('\n')}`)
  }
  parts.push(`When you open a PR, put ${issue.id} in its title or branch name.`)
  return parts.join('\n\n')
}
