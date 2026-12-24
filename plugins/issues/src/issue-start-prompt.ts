import type { IssueActivity, IssueRecord } from './issue-types'

/** Recorded when the owner releases a start; bookkeeping that no agent should read as guidance. */
export const RELEASED_START_NOTE =
  'Released an unconfirmed agent start after confirming that no agent is running.'

/** The shell command that reads an issue and its activity through the owning Quirky host. */
function issueShowCommand(issue: Pick<IssueRecord, 'id' | 'projectKey'>): string {
  return `quirky plugin call quirky.issues show --project ${shellQuote(issue.projectKey)} --input ${shellQuote(JSON.stringify({ id: issue.id }))} --json`
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * The prompt an agent starts from: the issue, its location and comments, and how to link its PR.
 * When the whole prompt doesn't satisfy `fits`, cuts the issue text and says where to read all of it.
 */
export function buildIssueStartPrompt(
  issue: Pick<IssueRecord, 'id' | 'projectKey' | 'title' | 'description' | 'location'>,
  comments: readonly Pick<IssueActivity, 'type' | 'body'>[],
  fits: (prompt: string) => boolean = () => true
): string {
  const head = `Work on ${issue.id}: ${issue.title}`
  const details: string[] = []
  if (issue.description.trim()) {
    details.push(issue.description.trim())
  }
  if (issue.location) {
    details.push(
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
    details.push(`Comments:\n${commentBodies.join('\n')}`)
  }
  const tail = `When you open a PR, put ${issue.id} in its title or branch name.`
  const full = [head, ...details, tail].join('\n\n')
  if (fits(full)) {
    return full
  }
  const notice = `This issue is too long to include in full, so the text above stops early. Read all of it, with every comment, before you start:\n\n\`\`\`sh\n${issueShowCommand(issue)}\n\`\`\``
  const text = details.join('\n\n')
  const cutAt = (length: number) => {
    let cut = text.slice(0, length)
    if (/[\uD800-\uDBFF]$/.test(cut)) {
      cut = cut.slice(0, -1)
    }
    return [head, `${cut.trimEnd()}…`, notice, tail].join('\n\n')
  }
  // byte limits make the fitting length depend on the script, so search for it
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(cutAt(mid))) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return cutAt(low)
}

/** Keeps the owning tracker and its access path attached even when the owner rewrites the task. */
export function buildIssueAgentPrompt(
  issue: Pick<IssueRecord, 'id' | 'projectKey'>,
  prompt: string
): string {
  const project = shellQuote(issue.projectKey)
  return [
    `Issue source: Quirky's built-in Issues plugin (quirky.issues), not Linear, Jira or GitHub Issues.`,
    `Issue: ${issue.id}\nProject: ${issue.projectKey}`,
    `Read the issue and its activity through the owning Quirky host:\n\n\`\`\`sh\nquirky plugin tools quirky.issues --project ${project} --json\n${issueShowCommand(issue)}\n\`\`\``,
    'Follow the discovered tool instructions and schemas. Before updating the issue, read it again and use its current revision as ifRevision.',
    "Do not inspect the user's browser, open tabs or other accounts to locate this issue. If the Issues commands are unavailable, denied or disconnected, report the failed operation; do not search another tracker or bypass project access.",
    `Owner's instructions:\n${prompt}`
  ].join('\n\n')
}
