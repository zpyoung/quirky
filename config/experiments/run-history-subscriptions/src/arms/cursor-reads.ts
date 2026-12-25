import {
  emptyView,
  requireGrant,
  type ArmHost,
  type ObserverLink,
  type ObserverRequest,
  type RunDetail,
  type RunObserver,
  type RunView,
  type SubscriptionArm
} from './subscription-arm.ts'

/** The Run History panel's own refresh delay. */
const REFRESH_DELAY_MS = 200
const INVALIDATION_HINT = JSON.stringify({ topic: 'history.invalidated' })

type RunsPage = { runs: RunDetail['run'][]; cursor: string | null }

class CursorReadObserver implements RunObserver {
  #link: ObserverLink | null = null
  #view = emptyView()
  #hinting = false
  #hintAgain = false
  #loading = false
  #loadAgain = false
  #refreshTimer = 0

  constructor(
    private readonly host: ArmHost,
    readonly request: ObserverRequest,
    private readonly closed: (observer: CursorReadObserver) => void
  ) {}

  connect(link: ObserverLink): void {
    requireGrant(this.host, this.request)
    this.#link = link
    this.#hinting = false
    this.#hintAgain = false
    this.#loading = false
    this.#loadAgain = false
    void this.#refresh(link)
  }

  disconnect(): void {
    this.#link = null
    this.#hinting = false
    this.#hintAgain = false
    this.#loadAgain = false
    this.closed(this)
  }

  revoke(): void {
    this.disconnect()
    this.#view = emptyView()
  }

  view(): RunView {
    return this.#view
  }

  queued(): number {
    return [this.#hinting, this.#hintAgain, this.#loading, this.#loadAgain].filter(Boolean).length
  }

  invalidated(): void {
    const link = this.#link
    if (!link) {
      return
    }
    if (this.#hinting) {
      this.#hintAgain = true
      return
    }
    this.#hinting = true
    void this.#sendHints(link)
  }

  async #sendHints(link: ObserverLink): Promise<void> {
    do {
      this.#hintAgain = false
      if (!(await link.transmit(INVALIDATION_HINT))) {
        return
      }
      void this.#refreshSoon(link)
    } while (this.#hintAgain)
    this.#hinting = false
  }

  /** Trailing debounce, as in the panel: a newer hint replaces the timer. */
  async #refreshSoon(link: ObserverLink): Promise<void> {
    this.#refreshTimer += 1
    const timer = this.#refreshTimer
    if ((await link.wait(REFRESH_DELAY_MS)) && timer === this.#refreshTimer) {
      await this.#refresh(link)
    }
  }

  async #refresh(link: ObserverLink): Promise<void> {
    if (this.#loading) {
      this.#loadAgain = true
      return
    }
    this.#loading = true
    do {
      this.#loadAgain = false
      if (!(await this.#load(link))) {
        return
      }
    } while (this.#loadAgain)
    this.#loading = false
  }

  async #load(link: ObserverLink): Promise<boolean> {
    const { reads } = this.host
    const { projectKey, selectedRunId } = this.request
    // Rows that move between pages stay on screen until the next refresh.
    const runs = { ...this.#view.runs }
    let through = 0
    let cursor: string | null = null
    do {
      const pageCursor: string | null = cursor
      const body = JSON.stringify({ name: 'runs.list', version: 1, projectKey, cursor: pageCursor })
      const answer = await link.request(body, () => {
        requireGrant(this.host, this.request)
        // Later pages may be newer. Only what the first page saw is certainly covered.
        through = pageCursor === null ? reads.sequence(projectKey) : through
        return JSON.stringify(reads.listPage(projectKey, pageCursor))
      })
      if (answer === null) {
        return false
      }
      const page = link.work((): RunsPage => JSON.parse(answer))
      for (const run of page.runs) {
        runs[run.runId] = run
      }
      cursor = page.cursor
    } while (cursor !== null)
    const answer = await link.request(
      JSON.stringify({ name: 'runs.get', version: 1, projectKey, runId: selectedRunId }),
      () => {
        requireGrant(this.host, this.request)
        return JSON.stringify(reads.detail(projectKey, selectedRunId))
      }
    )
    if (answer === null) {
      return false
    }
    return link.render(() => {
      const detail: RunDetail | null = JSON.parse(answer)
      this.#view = { runs, detail }
      return through
    })
  }
}

/** Today's reads: every refresh pages the whole list again, then re-reads the inspected run. */
export function createCursorReads(host: ArmHost): SubscriptionArm {
  const open = new Set<CursorReadObserver>()
  return {
    queueLimit: 4,
    observe(request) {
      const observer = new CursorReadObserver(host, request, (closed) => open.delete(closed))
      return {
        connect(link) {
          observer.connect(link)
          open.add(observer)
        },
        disconnect: () => observer.disconnect(),
        revoke: () => observer.revoke(),
        view: () => observer.view(),
        queued: () => observer.queued()
      }
    },
    committed(commit) {
      for (const observer of open) {
        if (observer.request.projectKey === commit.projectKey) {
          observer.invalidated()
        }
      }
    },
    // List cursors name a run, so there is no server-side position to expire.
    expireCursors() {},
    retained: () => open.size
  }
}
