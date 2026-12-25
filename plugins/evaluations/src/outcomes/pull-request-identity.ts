export type PullRequestIdentity = {
  key: string
  provider: 'github' | 'gitlab'
  repo: string
  number: number
}

export function pullRequestIdentity(
  provider: PullRequestIdentity['provider'],
  repo: string,
  number: number
): PullRequestIdentity {
  return { key: `${provider}:${repo.toLowerCase()}#${number}`, provider, repo, number }
}

/** Null for a link that isn't a pull or merge request. */
export function identifyPullRequest(url: string): PullRequestIdentity | null {
  if (!URL.canParse(url)) {
    return null
  }
  const { pathname, protocol, username } = new URL(url)
  if (!/^https?:$/.test(protocol) || username) {
    return null
  }
  const github = /^\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,9})(?:\/|$)/.exec(pathname)
  if (github?.[1]) {
    return pullRequestIdentity('github', github[1], Number(github[2]))
  }
  const gitlab = /^\/([\w./-]+?)\/-\/merge_requests\/([1-9]\d{0,9})(?:\/|$)/.exec(pathname)
  return gitlab?.[1] ? pullRequestIdentity('gitlab', gitlab[1], Number(gitlab[2])) : null
}

/** The pull request that this one says it undoes, in the words GitHub and GitLab write themselves. */
export function revertedPullRequest(
  body: string | null,
  { provider, repo }: PullRequestIdentity
): PullRequestIdentity | null {
  const pattern =
    provider === 'github'
      ? /^\s*Reverts\s+([\w.-]+\/[\w.-]+)?#([1-9]\d{0,9})\b/im
      : /\breverts merge request ([\w./-]+)?!([1-9]\d{0,9})\b/i
  const found = pattern.exec(body ?? '')
  return found ? pullRequestIdentity(provider, found[1] ?? repo, Number(found[2])) : null
}

export type IssueMentions = { named: string[]; mentioned: string[] }

const MENTION_LIMIT = 20
const ISSUE_ID = /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]{0,15}-[1-9]\d{0,9}(?![A-Za-z0-9])/g
const ISSUE_NUMBER = /(?<![A-Za-z0-9&/])#[1-9]\d{0,9}(?![A-Za-z0-9])/g

/** Issue IDs in the text. The text itself is not kept. A bare number may belong to any tracker. */
export function issueMentions(pr: {
  branch: string | null
  title: string
  body: string | null
}): IssueMentions {
  const find = (pattern: RegExp, ...texts: (string | null)[]) => [
    ...new Set(
      texts.flatMap((text) => [...(text ?? '').matchAll(pattern)].map(([id]) => id.toUpperCase()))
    )
  ]
  // Its body may have been rewritten, and the title it quotes names an issue it doesn't deliver.
  const isRevert = pr.title.startsWith('Revert "')
  const found = find(ISSUE_ID, pr.branch, pr.title)
  const named = isRevert ? [] : found.slice(0, MENTION_LIMIT)
  const mentioned = [
    ...new Set([
      ...(isRevert ? found : []),
      ...find(ISSUE_ID, pr.body),
      ...find(ISSUE_NUMBER, pr.title, pr.body)
    ])
  ]
  return {
    named,
    mentioned: mentioned.filter((id) => !named.includes(id)).slice(0, MENTION_LIMIT)
  }
}
