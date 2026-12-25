import { readRunList } from './run-list-pages.ts'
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

class CursorReadObserver implements RunObserver {
  #link: ObserverLink | null = null
  #view = emptyView()
  #hinting = false
  #hintAgain = false
  #loading = false
  #loadAgain = false
  #refreshTimer = 0
  #isListed = false

  constructor(
    private readonly host: ArmHost,
    readonly request: ObserverRequest,
    private readonly onlyVisibleRun: boolean,
    private readonly closed: (observer: CursorReadObserver) => void
  ) {}

  connect(link: ObserverLink): void {
    requireGrant(this.host, this.request)
    this.#link = link
    this.#isListed = false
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
    const list =
      this.onlyVisibleRun && this.#isListed
        ? { runs: this.#view.runs, through: 0 }
        : await readRunList(this.host, this.request, link, this.#view.runs)
    if (!list) {
      return false
    }
    this.#isListed = true
    const { runs } = list
    let { through } = list
    const answer = await link.request(
      JSON.stringify({ name: 'runs.get', version: 1, projectKey, runId: selectedRunId }),
      () => {
        requireGrant(this.host, this.request)
        through = this.onlyVisibleRun ? reads.sequence(projectKey) : through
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

function createReads(host: ArmHost, onlyVisibleRun: boolean): SubscriptionArm {
  const open = new Set<CursorReadObserver>()
  return {
    ...(onlyVisibleRun ? { followsVisibleRun: true } : {}),
    queueLimit: 4,
    observe(request) {
      const observer = new CursorReadObserver(host, request, onlyVisibleRun, (closed) =>
        open.delete(closed)
      )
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
    committed({ projectKey, runId }) {
      for (const observer of open) {
        const { request } = observer
        const isShown = !onlyVisibleRun || request.selectedRunId === runId
        if (request.projectKey === projectKey && isShown) {
          observer.invalidated()
        }
      }
    },
    // List cursors name a run, so there is no server-side position to expire.
    expireCursors() {},
    retained: () => open.size
  }
}

/** Today's reads: every refresh pages the whole list again, then re-reads the inspected run. */
export const createCursorReads = (host: ArmHost) => createReads(host, false)

/** The same reads for only what a live run covers, with a hint that already names the run. */
export const createVisibleRunReads = (host: ArmHost) => createReads(host, true)
