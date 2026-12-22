import type { IssueActivity, IssueRecord } from './issue-types'

/** Recorded when the owner releases a start; bookkeeping that no agent should read as guidance. */
export const RELEASED_START_NOTE =
  'Released an unconfirmed agent start after confirming that no agent is running.'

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
    .filter(
      (entry) =>
        entry.type === 'comment' && entry.body?.trim() && entry.body !== RELEASED_START_NOTE
    )
    .map((entry) => `- ${entry.body?.trim()}`)
  if (commentBodies.length > 0) {
    parts.push(`Comments:\n${commentBodies.join('\n')}`)
  }
  parts.push(`When you open a PR, put ${issue.id} in its title or branch name.`)
  return parts.join('\n\n')
}
