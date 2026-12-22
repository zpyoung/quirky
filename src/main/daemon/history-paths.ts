export function getHistorySessionDirName(sessionId: string): string {
  // Why: real session IDs embed worktree identity and can contain characters
  // such as `/` that are invalid in a path segment. Persist history under an
  // encoded directory name so crash recovery works without changing the
  // user-visible session ID.
  return encodeURIComponent(sessionId)
}
