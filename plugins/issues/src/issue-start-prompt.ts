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

/** Keeps the owning tracker and its access path attached even when the owner rewrites the task. */
export function buildIssueAgentPrompt(
  issue: Pick<IssueRecord, 'id' | 'projectKey'>,
  prompt: string
): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
  const project = quote(issue.projectKey)
  const input = quote(JSON.stringify({ id: issue.id }))
  return [
    `Issue source: Quirky's built-in Issues plugin (quirky.issues), not Linear, Jira or GitHub Issues.`,
    `Issue: ${issue.id}\nProject: ${issue.projectKey}`,
    `Read the issue and its activity through the owning Quirky host:\n\n\`\`\`sh\nquirky plugin tools quirky.issues --project ${project} --json\nquirky plugin call quirky.issues show --project ${project} --input ${input} --json\n\`\`\``,
    'Follow the discovered tool instructions and schemas. Before updating the issue, read it again and use its current revision as ifRevision.',
    "Do not inspect the user's browser, open tabs or other accounts to locate this issue. If the Issues commands are unavailable, denied or disconnected, report the failed operation; do not search another tracker or bypass project access.",
    `Owner's instructions:\n${prompt}`
  ].join('\n\n')
}
