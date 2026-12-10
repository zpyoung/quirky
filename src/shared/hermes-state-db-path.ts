const HERMES_PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/

export function splitHermesStateDbPath(path: string): { dbPath: string; sessionId: string } | null {
  const index = path.lastIndexOf('/state.db#')
  if (!path.startsWith('/') || index === -1) {
    return null
  }
  const end = index + '/state.db'.length
  const sessionId = path.slice(end + 1)
  return /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(sessionId)
    ? { dbPath: path.slice(0, end), sessionId }
    : null
}

export function hermesStateDbProfileArgs(path: string | null | undefined): string[] {
  const row = path && splitHermesStateDbPath(path)
  if (!row) {
    return []
  }
  const profile = /\/profiles\/([^/]+)\/state\.db$/.exec(row.dbPath)?.[1] ?? 'default'
  return HERMES_PROFILE_NAME.test(profile) ? ['-p', profile] : []
}
