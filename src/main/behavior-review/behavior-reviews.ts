import type {
  BehaviorReviewState,
  BehaviorReviewUnavailable
} from '../../shared/behavior-review/behavior-review'
import { SYSTEM_EXPLORER } from '../../shared/behavior-review/system-explorer'
import type { ProviderReader } from '../plugins/plugin-provider-read'
import type { PluginService } from '../plugins/plugin-service'
import {
  type AskAnalyzer,
  compareBehavior,
  ComparisonUnavailable,
  saysWhy,
  type BehaviorComparison
} from './behavior-comparison'
import { explorerPlaceOf } from './explorer-context'
import type { ObservedRuns } from './observed-runs'
import { RequirementGaps } from './requirement-gaps'

export const BEHAVIOR_ANALYZER = SYSTEM_EXPLORER.pluginKey
const ANALYZER_VERSION = 1

/** Clients ask every few seconds while they show a comparison, so this long means nobody does. */
const ABANDONED_MS = 30_000
const KEPT_ANSWERS = 32
/** Long enough that a card shown again doesn't retry what just failed. */
const FAILURE_MS = 60_000

export type AnalyzerPort = Pick<PluginService, 'providers'>

/** One comparison a client reads. Equal keys share one run and one answer. */
export type ReviewRequest = {
  key: string
  projectKey: string
  comparison: BehaviorComparison
  /** The reader named a repository, so what is approved in the compared workspace isn't about it. */
  anyWorkspace?: boolean
}

type Job = {
  request: ReviewRequest
  /** The analyzer the answer comes from. Another one has to compare again. */
  revision: string
  reader: ProviderReader
  abort: AbortController
  askedAt: number
  settledAt: number | null
  state: Extract<BehaviorReviewState, { state: 'building' | 'ready' | 'unavailable' }>
  /** What the owner approved, beside a comparison that is ready. */
  gaps: RequirementGaps | null
}

/**
 * Comparisons of two versions of a project, run in the background and shared by everyone who reads
 * them. It keeps answers and no authority: each read checks the analyzer and the reader's grant again.
 */
export class BehaviorReviews {
  private readonly jobs = new Map<string, Job>()
  private running: Job | null = null

  constructor(
    private readonly analyzer: () => AnalyzerPort | null,
    private readonly now: () => number = Date.now
  ) {}

  /** What is known about a comparison. Only `start` makes the analyzer do any work. */
  async read(
    request: ReviewRequest,
    reader: ProviderReader,
    { start, retry = false }: { start: boolean; retry?: boolean }
  ): Promise<BehaviorReviewState> {
    // First, since the grant can end while the analyzer looks for the runs.
    const ask = this.askAs(request, reader)
    const runs = request.anyWorkspace
      ? null
      : await this.jobs.get(request.key)?.gaps?.readableRuns(ask)
    const allowed = await this.admitted(request, reader)
    const known = this.jobs.get(request.key)
    if (!allowed.available) {
      // A paired device without a grant must not end what the owner is reading.
      if (known && allowed.analyzerGone) {
        this.drop(known)
      }
      return { state: 'unavailable', reason: allowed.reason }
    }
    const again = start && retry && known?.state.state === 'unavailable'
    if (known && (again || known.revision !== allowed.revision)) {
      this.drop(known)
    }
    const job = this.current(request.key)
    if (job) {
      job.askedAt = this.now()
      this.jobs.delete(request.key)
      this.jobs.set(request.key, job)
      // Nothing may wait between the check of the grant and this answer.
      return request.anyWorkspace ? job.state : this.answerOf(job, ask, runs ?? null)
    }
    if (!start) {
      return { state: 'idle' }
    }
    const started: Job = {
      request,
      revision: allowed.revision,
      reader,
      abort: new AbortController(),
      askedAt: this.now(),
      settledAt: null,
      state: { state: 'building', phase: 'before', done: 0, total: 0 },
      gaps: null
    }
    this.jobs.set(request.key, started)
    this.forgetOldest()
    this.runNext()
    return started.state
  }

  private answerOf(
    { state, gaps }: Job,
    ask: AskAnalyzer,
    runs: ObservedRuns | null
  ): BehaviorReviewState {
    if (state.state !== 'ready' || !gaps) {
      return state
    }
    const requirements = gaps.latest(ask, runs)
    return requirements ? { ...state, requirements } : state
  }

  /** Why this reader learns nothing about a project, or null when they may. */
  async refusal(
    project: Pick<ReviewRequest, 'projectKey'>,
    reader: ProviderReader
  ): Promise<BehaviorReviewUnavailable | null> {
    const allowed = await this.admitted(project, reader)
    return allowed.available ? null : allowed.reason
  }

  private current(key: string): Job | null {
    const job = this.jobs.get(key)
    if (
      job?.state.state === 'unavailable' &&
      job.settledAt !== null &&
      this.now() - job.settledAt > FAILURE_MS
    ) {
      this.drop(job)
      return null
    }
    return job ?? null
  }

  private async admitted(
    { projectKey }: Pick<ReviewRequest, 'projectKey'>,
    reader: ProviderReader
  ) {
    const paired = reader.kind === 'paired-device'
    const refused = (reason: 'not-enabled' | 'not-granted' | 'analyzer-outdated') =>
      ({
        available: false,
        // A device can't tell a missing analyzer from a project it has no grant for.
        reason: paired ? 'not-enabled' : reason,
        analyzerGone: !paired
      }) as const
    const analyzer = this.analyzer()
    if (!analyzer) {
      return refused('not-enabled')
    }
    try {
      const check = await analyzer.providers.check(
        {
          pluginKey: BEHAVIOR_ANALYZER,
          projectKey,
          name: 'index_pinned_tree',
          version: ANALYZER_VERSION
        },
        reader
      )
      return check.available
        ? check
        : refused(check.reason === 'incompatible' ? 'analyzer-outdated' : 'not-enabled')
    } catch (error) {
      if (saysWhy(error, 'scope_denied')) {
        return refused('not-granted')
      }
      throw error
    }
  }

  private drop(job: Job): void {
    job.abort.abort()
    if (this.jobs.get(job.request.key) === job) {
      this.jobs.delete(job.request.key)
    }
  }

  private forgetOldest(): void {
    for (const job of this.jobs.values()) {
      if (this.jobs.size <= KEPT_ANSWERS) {
        return
      }
      if (job.settledAt !== null) {
        this.drop(job)
      }
    }
  }

  /** One at a time, the one someone asked about last first: an index build takes a whole core. */
  private runNext(): void {
    if (this.running) {
      return
    }
    const waiting = [...this.jobs.values()].filter((job) => job.settledAt === null)
    for (const job of waiting) {
      if (this.isAbandoned(job)) {
        this.drop(job)
      }
    }
    const next = waiting.findLast(({ abort }) => !abort.signal.aborted)
    if (next) {
      this.running = next
      void this.run(next)
    }
  }

  private isAbandoned(job: Job): boolean {
    return this.now() - job.askedAt > ABANDONED_MS
  }

  private async run(job: Job): Promise<void> {
    const watch = setInterval(() => {
      if (this.isAbandoned(job)) {
        this.drop(job)
      }
    }, ABANDONED_MS / 2)
    watch.unref()
    try {
      const { comparison, projectKey } = job.request
      const ask = this.askAs(job.request, job.reader)
      const state = await compareBehavior(
        comparison,
        ask,
        (progress) => {
          job.state = progress
        },
        job.abort.signal
      )
      if (state.state === 'ready') {
        const explorer = await explorerPlaceOf(projectKey, comparison, state.review, ask)
        job.abort.signal.throwIfAborted()
        job.state = explorer ? { ...state, explorer } : state
        job.gaps = new RequirementGaps(comparison, state.review, this.now)
        if (!job.request.anyWorkspace) {
          // Whoever is waiting for the comparison asks again soon, and often finds the results there.
          job.gaps.refresh(ask)
        }
      } else if (state.state !== 'idle') {
        job.state = state
      }
      job.settledAt = this.now()
    } catch (error) {
      if (job.abort.signal.aborted || saysWhy(error, 'scope_denied', 'stale_generation')) {
        // The grant or the analyzer changed underneath, so the next read starts over.
        this.drop(job)
      } else {
        job.state = { state: 'unavailable', reason: 'failed' }
        job.settledAt = this.now()
      }
    } finally {
      clearInterval(watch)
      this.running = null
      this.runNext()
    }
  }

  private askAs({ projectKey }: ReviewRequest, reader: ProviderReader): AskAnalyzer {
    return async (name, input) => {
      const answer = await this.analyzer()?.providers.read(
        { pluginKey: BEHAVIOR_ANALYZER, projectKey, name, version: ANALYZER_VERSION, input },
        reader
      )
      if (!answer?.available) {
        throw new ComparisonUnavailable(
          answer?.reason === 'incompatible' ? 'analyzer-outdated' : 'not-enabled'
        )
      }
      return answer.result
    }
  }
}
