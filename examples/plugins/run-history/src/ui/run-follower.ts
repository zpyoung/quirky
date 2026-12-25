import type { ResourceView } from '@quirky/plugin-sdk/live-resources'
import {
  fields,
  ResourceFollower,
  type Fields,
  type Invoke,
  type ResourceState
} from './resource-follower.ts'

/** In `fallback`, read the run with `panel.get` instead. */
export type RunState = Omit<ResourceState, 'view'> & {
  /** Null when there is no valid revision, or when it may no longer be shown. */
  run: Fields | null
  stages: { summary: Fields; detail: Fields | null }[]
}

function hasDetail(stage: Fields): boolean {
  return Object.values(fields(stage.totals)).some((total) => total !== 0)
}

/** Follows the one run on screen, and reads the details of the stages that change. */
export class RunFollower {
  private readonly projectKey: string
  private readonly runId: string
  private readonly invoke: Invoke
  private readonly onState: (state: RunState) => void
  private readonly live: ResourceFollower
  private state: ResourceState = { phase: 'loading', reason: null, view: null, checkedAt: null }
  /** Each stage's checks, sessions and decisions, by stage ID. */
  private readonly details = new Map<string, Fields>()
  /** Stages whose detail has to be read, each with the summary that asked for it. */
  private readonly outdated = new Map<string, Fields>()
  private reading: symbol | null = null
  private isClosed = false

  constructor(
    target: { projectKey: string; runId: string },
    invoke: Invoke,
    onState: (state: RunState) => void
  ) {
    this.projectKey = target.projectKey
    this.runId = target.runId
    this.invoke = invoke
    this.onState = onState
    const { projectKey, runId: key } = target
    this.live = new ResourceFollower({ projectKey, type: 'run', key }, invoke, (state) =>
      this.accept(state)
    )
  }

  start(): void {
    this.reading = null
    this.live.start()
  }

  pause(): void {
    this.reading = null
    this.live.pause()
  }

  close(): void {
    this.isClosed = true
    this.live.close()
    this.forget()
  }

  private accept(state: ResourceState): void {
    if (state.view) {
      this.noteChangedStages(state.view)
    } else {
      this.forget()
    }
    this.state = state
    this.report()
    if (state.phase === 'live' || state.phase === 'stale') {
      void this.readDetails()
    }
  }

  private forget(): void {
    this.reading = null
    this.details.clear()
    this.outdated.clear()
  }

  private noteChangedStages({ records }: ResourceView): void {
    for (const [id, stage] of records) {
      if (id === 'run' || stage === this.state.view?.records.get(id)) {
        continue
      }
      const stageId = String(stage.stageId)
      if (hasDetail(stage)) {
        this.outdated.set(stageId, stage)
      } else {
        this.details.set(stageId, {})
      }
    }
  }

  /** One read at a time. Stages that change meanwhile share the next one. */
  private async readDetails(): Promise<void> {
    if (this.reading) {
      return
    }
    const { projectKey, runId } = this
    const reading = Symbol('reading')
    this.reading = reading
    while (this.outdated.size > 0) {
      const wanted = new Map(this.outdated)
      const answer = await this.invoke('panel.stages', {
        projectKey,
        runId,
        stageIds: [...wanted.keys()]
      }).catch(() => null)
      if (reading !== this.reading) {
        return
      }
      if (!answer) {
        // They stay outdated, so the next answer from the host reads them again.
        break
      }
      const { stages } = fields(answer)
      for (const stage of Array.isArray(stages) ? stages : []) {
        const detail = fields(stage)
        this.details.set(String(detail.stageId), detail)
      }
      for (const [stageId, summary] of wanted) {
        if (this.outdated.get(stageId) === summary) {
          this.outdated.delete(stageId)
        }
      }
      this.report()
    }
    this.reading = null
  }

  private report(): void {
    if (this.isClosed) {
      return
    }
    const { view, ...shown } = this.state
    this.onState({
      ...shown,
      run: view?.records.get('run') ?? null,
      stages: [...(view?.records ?? [])]
        .flatMap(([id, summary]) =>
          id === 'run' ? [] : [{ summary, order: Number(summary.ordinal) }]
        )
        .sort((left, right) => left.order - right.order)
        .map(({ summary }) => ({
          summary,
          detail: this.details.get(String(summary.stageId)) ?? null
        }))
    })
  }
}
