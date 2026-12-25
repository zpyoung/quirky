import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { posix } from 'node:path'
import type { z } from 'zod'
import type {
  BehaviorReview,
  BehaviorReviewState,
  BehaviorReviewUnavailable
} from '../../shared/behavior-review/behavior-review'
import { behaviorReviewSummary } from '../../shared/behavior-review/behavior-review-text'
import {
  comparisonAnswer,
  pinnedIndexAnswer,
  reviewOf,
  savedIndexesAnswer,
  type ComparisonAnswer,
  type ReadyIndex
} from './analyzer-answers'

export const MAX_REVIEWED_CHANGES = 60
/** The analyzer's own limit on named files. */
export const MAX_NAMED_PATHS = 100
const MAX_RESTARTS = 3
const BUSY_WAIT_MS = 1_000
const MAX_BUSY_WAITS = 60

/** Asks the analyzer one question. It throws when the analyzer can't be asked at all. */
export type AskAnalyzer = (name: string, input: unknown) => Promise<unknown>

/** The two versions to compare. */
export type ComparedVersions =
  | {
      basis: 'pinned-trees'
      /** Called before each use, since the host forgets a pin that nobody asked for in a while. */
      pins: { before: () => string; after: () => string }
    }
  | {
      basis: 'folder-captures'
      /** A capture from before this can't show what came after it. */
      changedUntil: number
    }

export type BehaviorComparison = {
  workspaceId: string
  versions: ComparedVersions
  /** Changed files, from the workspace's root. A folder is compared by these alone. */
  paths: readonly string[]
  /** The folder the reviewer's paths start from, when it isn't the workspace's root. */
  folder: string | null
}

/** Two captures of a folder can hold edits from any time, so only named files count. */
export function onlyNamedFiles({
  versions,
  paths
}: Pick<BehaviorComparison, 'versions' | 'paths'>): { paths?: string[] } {
  return versions.basis === 'folder-captures' ? { paths: paths.slice(0, MAX_NAMED_PATHS) } : {}
}

export type ComparisonProgress = Extract<BehaviorReviewState, { state: 'building' }>

export class ComparisonUnavailable extends Error {
  constructor(readonly reason: BehaviorReviewUnavailable) {
    super(reason)
    this.name = 'ComparisonUnavailable'
  }
}

/** Whether a question was refused for one of these reasons of the host. */
export function saysWhy(error: unknown, ...reasons: string[]): boolean {
  return error instanceof Error && reasons.includes(error.message)
}

/** An index went away or a version changed while it was read. Another try can succeed. */
class ComparisonInterrupted extends Error {}

class TooLarge extends Error {}

const INTERRUPTIONS: ReadonlySet<string> = new Set([
  'superseded',
  'cache_changed',
  'operation_reused',
  'snapshot_expired',
  'source_changed',
  'too_many_handles',
  'operation_in_use',
  'baseline_unavailable',
  'after_unavailable',
  'generation_unavailable',
  'extractor_outdated',
  'cancelled'
])

function refused(reason: string): Error {
  if (INTERRUPTIONS.has(reason)) {
    return new ComparisonInterrupted(reason)
  }
  switch (reason) {
    case 'quota_exceeded':
    case 'timed_out':
      return new TooLarge(reason)
    case 'pin_unavailable':
      return new ComparisonUnavailable('versions-gone')
    case 'peer_unsupported':
    case 'wrong_host':
      return new ComparisonUnavailable('remote')
    default:
      return new ComparisonUnavailable('failed')
  }
}

/** The deepest folder that holds every changed file, or null when that is the whole workspace. */
export function commonFolder(paths: readonly string[]): string | null {
  const [first, ...rest] = paths.map((path) => posix.dirname(path).split('/'))
  if (!first) {
    return null
  }
  const shared = rest.reduce((folder, other) => {
    const differs = folder.findIndex((segment, at) => segment !== other[at])
    return differs === -1 ? folder : folder.slice(0, differs)
  }, first)
  const folder = shared.join('/')
  return folder === '' || folder === '.' ? null : folder
}

/** A workspace path as seen from one of its folders, or null for one outside it. */
function fromFolder(folder: string | null, path: string): string | null {
  return folder === null
    ? path
    : path.startsWith(`${folder}/`)
      ? path.slice(folder.length + 1)
      : null
}

class ComparisonRun {
  constructor(
    private readonly comparison: BehaviorComparison,
    private readonly ask: AskAnalyzer,
    private readonly report: (progress: ComparisonProgress) => void,
    private readonly signal: AbortSignal
  ) {}

  private async question<Answer>(
    schema: z.ZodType<Answer>,
    name: string,
    input: unknown
  ): Promise<Answer> {
    this.signal.throwIfAborted()
    const answer = schema.safeParse(await this.ask(name, input))
    this.signal.throwIfAborted()
    if (!answer.success) {
      throw new ComparisonUnavailable('analyzer-outdated')
    }
    return answer.data
  }

  private async indexed(
    phase: 'before' | 'after',
    pin: () => string,
    within: string | null
  ): Promise<ReadyIndex> {
    const { workspaceId } = this.comparison
    const build = { operationId: randomUUID(), workspaceId, ...(within ? { within } : {}) }
    let finished = false
    try {
      for (let waits = 0; ;) {
        const answer = await this.question(pinnedIndexAnswer, 'index_pinned_tree', {
          ...build,
          pin: pin()
        })
        if (answer.status === 'ready') {
          finished = true
          return answer
        }
        if (answer.status === 'building') {
          this.report({ state: 'building', phase, done: answer.done, total: answer.total })
          continue
        }
        const reason = answer.status === 'cancelled' ? 'cancelled' : answer.reason
        if (reason !== 'refresh_in_progress' || waits === MAX_BUSY_WAITS) {
          finished = true
          throw refused(reason)
        }
        waits += 1
        await delay(BUSY_WAIT_MS, undefined, { signal: this.signal })
      }
    } finally {
      if (!finished) {
        // The build would hold a snapshot open until it went idle.
        await this.ask('index_pinned_tree', { ...build, pin: pin(), cancel: true }).catch(
          () => null
        )
      }
    }
  }

  private async versions(
    within: string | null
  ): Promise<Pick<BehaviorReview, 'basis' | 'before' | 'after' | 'within'>> {
    const { versions, workspaceId, folder } = this.comparison
    const version = ({ generationId, complete, publishedAt }: ReadyIndex) => ({
      generation: generationId,
      complete,
      capturedAt: publishedAt
    })
    if (versions.basis === 'pinned-trees') {
      const { basis, pins } = versions
      const before = await this.indexed('before', pins.before, within)
      const after = await this.indexed('after', pins.after, within)
      return {
        basis,
        before: version(before),
        after: version(after),
        ...(within && within !== folder ? { within: fromFolder(folder, within) ?? within } : {})
      }
    }
    const saved = await this.question(savedIndexesAnswer, 'saved_indexes', { workspaceId })
    const { baseline, current } = saved
    if (!baseline || !current || current.publishedAt < versions.changedUntil) {
      throw new ComparisonUnavailable('no-versions')
    }
    return { basis: versions.basis, before: version(baseline), after: version(current) }
  }

  private async compared(within: string | null): Promise<BehaviorReview> {
    const { folder } = this.comparison
    const sides = await this.versions(within)
    this.report({ state: 'building', phase: 'compare', done: 0, total: 1 })
    const pages: ComparisonAnswer[] = []
    let cursor: string | null = null
    let found = 0
    do {
      const page: ComparisonAnswer = await this.question(comparisonAnswer, 'compare_behavior', {
        before: { generationId: sides.before.generation },
        after: { generationId: sides.after.generation },
        changes: MAX_REVIEWED_CHANGES,
        ...onlyNamedFiles(this.comparison),
        ...(cursor ? { cursor } : {})
      })
      if (page.status === 'unavailable' || page.status === 'stale') {
        throw page.status === 'stale'
          ? new ComparisonInterrupted('stale')
          : refused(page.reason ?? '')
      }
      pages.push(page)
      found += page.changes.length
      cursor = page.cursor
    } while (cursor && found < MAX_REVIEWED_CHANGES)
    return reviewOf(pages, sides, (path) => fromFolder(folder, path))
  }

  async review(): Promise<BehaviorReview> {
    const { folder, paths, versions } = this.comparison
    let within = folder
    for (let restarts = 0; ;) {
      try {
        return await this.compared(within)
      } catch (error) {
        const smaller = commonFolder(paths)
        if (
          error instanceof TooLarge &&
          versions.basis === 'pinned-trees' &&
          smaller !== null &&
          smaller !== within
        ) {
          within = smaller
        } else if (error instanceof ComparisonInterrupted && restarts < MAX_RESTARTS) {
          restarts += 1
        } else {
          throw error
        }
      }
    }
  }
}

/**
 * Has the analyzer index both versions and compare them. It rejects only once `signal` aborts or
 * the analyzer can't be asked, so everything it could find out about the versions is an answer.
 */
export async function compareBehavior(
  comparison: BehaviorComparison,
  ask: AskAnalyzer,
  report: (progress: ComparisonProgress) => void,
  signal: AbortSignal
): Promise<BehaviorReviewState> {
  try {
    const review = await new ComparisonRun(comparison, ask, report, signal).review()
    return { state: 'ready', review, summary: behaviorReviewSummary(review) }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ComparisonUnavailable) {
      return { state: 'unavailable', reason: error.reason }
    }
    if (error instanceof TooLarge) {
      return { state: 'unavailable', reason: 'too-large' }
    }
    if (error instanceof ComparisonInterrupted) {
      return { state: 'unavailable', reason: 'failed' }
    }
    throw error
  }
}
