const VIEWER_TTL_MS = 60 * 60_000

/**
 * Your GitHub login, cached for an hour so the PR channel, the sweep and merges don't spawn
 * `gh api user` on every read. A failed lookup is not cached, so the next read retries it.
 */
export class BotPRViewer {
  private cached: { login: string; at: number } | null = null
  private pending: Promise<string | null> | null = null

  constructor(
    private readonly lookup: () => Promise<string | null>,
    private readonly now: () => number = Date.now
  ) {}

  login(): Promise<string | null> {
    if (this.cached !== null && this.now() - this.cached.at < VIEWER_TTL_MS) {
      return Promise.resolve(this.cached.login)
    }
    this.pending ??= this.lookup()
      .then((login) => {
        const trimmed = login?.trim() ?? ''
        this.cached = trimmed === '' ? null : { login: trimmed, at: this.now() }
        return this.cached?.login ?? null
      })
      .catch(() => null)
      .finally(() => {
        this.pending = null
      })
    return this.pending
  }
}

/** Whether a PR author is you; an unknown author or viewer is never you. */
export function isViewer(authorLogin: string | null | undefined, viewer: string | null): boolean {
  return (
    viewer !== null &&
    typeof authorLogin === 'string' &&
    authorLogin.trim().toLowerCase() === viewer.toLowerCase()
  )
}
