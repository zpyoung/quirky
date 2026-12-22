import type { GitHubAssignableUser, GitHubProjectRow } from './mobile-tasks-legacy-foundation'

/** `current` without `remove`, then `add`, with duplicates dropped. */
export function editedNameList(
  current: readonly string[],
  remove: readonly string[] | undefined,
  add: readonly string[] | undefined
): string[] {
  return [...new Set([...current.filter((name) => !(remove ?? []).includes(name)), ...(add ?? [])])]
}

/** A GitHub or GitLab work item as it reads after its labels, and maybe its title, were saved. */
export function withSavedTitleAndLabels<
  Item extends { title: string; source: { title: string; labels: string[] } }
>(item: Item, title: string | undefined, labels: string[]): Item {
  return {
    ...item,
    ...(title ? { title } : {}),
    source: { ...item.source, ...(title ? { title } : {}), labels }
  }
}

/** A project row as it reads after its title, body or state was saved. */
export function withSavedContent(
  row: GitHubProjectRow,
  updates: { title?: string; body?: string; state?: 'open' | 'closed' }
): GitHubProjectRow {
  return {
    ...row,
    content: {
      ...row.content,
      ...(updates.title !== undefined ? { title: updates.title } : {}),
      ...(updates.body !== undefined ? { body: updates.body } : {}),
      ...(updates.state !== undefined
        ? { state: updates.state === 'closed' ? 'CLOSED' : 'OPEN' }
        : {})
    }
  }
}

/** The requested reviewers once `logins` were asked too, matched by login whatever its case. */
export function withRequestedReviewers(
  current: readonly GitHubAssignableUser[],
  logins: readonly string[]
): GitHubAssignableUser[] {
  const byLogin = new Map<string, GitHubAssignableUser>()
  for (const reviewer of current) {
    const login = reviewer.login.trim()
    if (login) {
      byLogin.set(login.toLowerCase(), reviewer)
    }
  }
  for (const login of logins) {
    const normalized = login.trim().replace(/^@/, '')
    if (normalized && !byLogin.has(normalized.toLowerCase())) {
      byLogin.set(normalized.toLowerCase(), { login: normalized, name: null, avatarUrl: null })
    }
  }
  return Array.from(byLogin.values())
}
