import type { ExportedRunSummary } from '../../../../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import type { ProjectCommit, RunDetail, RunReads, RunView } from './subscription-arm.ts'

export type ProjectionChange = {
  sequence: number
  runId: string
  before: ExportedRunSummary | null
  after: ExportedRunSummary
  /** Set only while some observer inspects this run. */
  detailBefore: RunDetail | null
  detailAfter: RunDetail | null
}

/** One upstream read per change, shared by every subscriber of a project. */
export class RunProjection {
  readonly epoch: string
  sequence: number
  readonly #reads: RunReads
  readonly #projectKey: string
  readonly #summaries = new Map<string, ExportedRunSummary>()
  readonly #details = new Map<string, { detail: RunDetail | null; holds: number }>()

  constructor(reads: RunReads, projectKey: string, epoch: string) {
    this.#reads = reads
    this.#projectKey = projectKey
    this.epoch = epoch
    this.sequence = reads.sequence(projectKey)
    let cursor: string | null = null
    do {
      const page = reads.listPage(projectKey, cursor)
      for (const run of page.runs) {
        this.#summaries.set(run.runId, run)
      }
      cursor = page.cursor
    } while (cursor !== null)
  }

  holdDetail(runId: string): void {
    const held = this.#details.get(runId)
    if (held) {
      held.holds += 1
    } else {
      this.#details.set(runId, { detail: this.#reads.detail(this.#projectKey, runId), holds: 1 })
    }
  }

  releaseDetail(runId: string): void {
    const held = this.#details.get(runId)
    if (held) {
      held.holds -= 1
      if (held.holds === 0) {
        this.#details.delete(runId)
      }
    }
  }

  apply(commit: ProjectCommit): ProjectionChange | null {
    const after = this.#reads.summary(this.#projectKey, commit.runId)
    if (!after) {
      return null
    }
    const before = this.#summaries.get(commit.runId) ?? null
    this.#summaries.set(commit.runId, after)
    this.sequence = commit.sequence
    const held = this.#details.get(commit.runId)
    const detailBefore = held?.detail ?? null
    if (held) {
      held.detail = this.#reads.detail(this.#projectKey, commit.runId)
    }
    return {
      sequence: commit.sequence,
      runId: commit.runId,
      before,
      after,
      detailBefore,
      detailAfter: held?.detail ?? null
    }
  }

  summaries(runIds: Iterable<string>): ExportedRunSummary[] {
    return [...runIds].flatMap((runId) => this.#summaries.get(runId) ?? [])
  }

  detail(runId: string): RunDetail | null {
    return this.#details.get(runId)?.detail ?? null
  }

  view(selectedRunId: string): Pick<RunView, 'runs'> & { detail: RunDetail | null } {
    return { runs: Object.fromEntries(this.#summaries), detail: this.detail(selectedRunId) }
  }
}
