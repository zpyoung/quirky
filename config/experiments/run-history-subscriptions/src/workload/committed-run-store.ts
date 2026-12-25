import { readLiveRun } from '../../../../../plugins/pipelines/src/history/live-run-frames'
import { LIVE_RUN_TYPES } from '../../../../../plugins/pipelines/src/history/live-run-records'
import { RunHistoryStore } from '../../../../../plugins/pipelines/src/history/run-history'
import { PipelinesDb, sha256Hex } from '../../../../../plugins/pipelines/src/store/pipelines-db'
import type { RunLiveChange } from '../../../../../plugins/pipelines/src/store/run-live-positions'
import type { ResourceProviderRequest } from '../../../../../src/packages/plugin-sdk/live-resources'
import type { RunDetail, RunReads } from '../arms/subscription-arm.ts'
import type { SeedRun, StageCommit, UsageCommit } from './run-history-workload.ts'

export type RunChange = ReturnType<RunHistoryStore['listRunChanges']>['events'][number]

/** The limits `runs.list` and `runs.changes` allow and the Run History worker asks for. */
const LIST_LIMIT = 100
const CHANGES_LIMIT = 50

/** The real Pipelines store in memory, driven by the replay. */
export class CommittedRunStore implements RunReads {
  /** Provider reads, so sharing an upstream read is visible. */
  readCount = 0
  #changes: RunLiveChange[] = []
  readonly #db = new PipelinesDb(':memory:', {
    inMemory: true,
    onRunChanges: (changes) => this.#changes.push(...changes)
  })
  readonly #history = new RunHistoryStore(this.#db)
  readonly #sequences = new Map<string, number>()
  readonly #scopes = new Map<string, string>()

  constructor(seedRuns: SeedRun[]) {
    this.#db.transaction(() => {
      for (const run of seedRuns) {
        this.#insertRun(run)
      }
    })
    for (const projectKey of new Set(seedRuns.map((run) => run.projectKey))) {
      this.#history.usage.save(
        projectKey,
        seedRuns.filter((run) => run.projectKey === projectKey).map((run) => run.sample)
      )
    }
    this.#takeChanges()
  }

  apply(commit: StageCommit | UsageCommit): { sequence: number; changes: RunLiveChange[] } {
    if (commit.kind === 'usage') {
      this.#history.usage.save(commit.projectKey, [commit.sample])
    } else {
      this.#db.transaction(() => this.#advance(commit))
    }
    const sequence = this.sequence(commit.projectKey) + 1
    this.#sequences.set(commit.projectKey, sequence)
    return { sequence, changes: this.#takeChanges() }
  }

  sequence(projectKey: string): number {
    return this.#sequences.get(projectKey) ?? 0
  }

  listPage(projectKey: string, cursor: string | null) {
    this.readCount += 1
    const { runs, cursor: next } = this.#history.listRuns(projectKey, {
      limit: LIST_LIMIT,
      ...(cursor ? { cursor } : {})
    })
    return { runs, cursor: next }
  }

  summary(projectKey: string, runId: string) {
    this.readCount += 1
    const scopeId = this.#scopes.get(runId)
    if (scopeId === undefined) {
      return null
    }
    return this.#history.listRuns(projectKey, { scopeId, limit: 1 }).runs[0] ?? null
  }

  detail(projectKey: string, runId: string): RunDetail | null {
    this.readCount += 1
    const found = this.#history.getRunDetail(projectKey, runId)
    return found && { run: found.run, stages: found.stages }
  }

  live(projectKey: string, { type: typeName, ...request }: ResourceProviderRequest) {
    this.readCount += 1
    const type = LIVE_RUN_TYPES.find((candidate) => candidate === typeName)
    if (!type) {
      throw new Error('invalid_resource_request')
    }
    return readLiveRun(this.#db, this.#history, projectKey, { ...request, type })
  }

  changesAfter(projectKey: string, cursor: string | null) {
    return this.#history.listRunChanges(projectKey, {
      limit: CHANGES_LIMIT,
      ...(cursor ? { cursor } : {})
    })
  }

  close(): void {
    this.#db.close()
  }

  #takeChanges(): RunLiveChange[] {
    const changes = this.#changes
    this.#changes = []
    return changes
  }

  #insertRun(run: SeedRun): void {
    this.#scopes.set(run.runId, run.scopeId)
    this.#db.db
      .prepare(
        `INSERT INTO runs(
           project_key, run_id, scope_id, pipeline_id, pipeline_name,
           definition_revision, definition_digest, definition_json, one_off, one_off_json,
           status, current_stage_id, revision, scope_epoch, membership_revision, lease_json,
           state_json, started_at, updated_at, finished_at, archived_at
         ) VALUES (?, ?, ?, 'feature', ?, 1, ?, '{}', 0, NULL,
                   'running', ?, 1, 1, 1, NULL, '{}', ?, ?, NULL, NULL)`
      )
      .run(
        run.projectKey,
        run.runId,
        run.scopeId,
        run.pipelineName,
        sha256Hex('feature'),
        run.stages[0].stageId,
        run.startedAt,
        run.startedAt
      )
    for (const stage of run.stages) {
      this.#history.upsertStageHistory(run.projectKey, run.runId, stage)
    }
  }

  #advance(commit: StageCommit): void {
    const { projectKey, runId } = commit
    this.#db.db
      .prepare(
        `UPDATE runs SET status = ?, current_stage_id = ?, revision = ?, updated_at = ?, finished_at = ?
         WHERE project_key = ? AND run_id = ?`
      )
      .run(
        commit.status,
        commit.currentStageId,
        commit.revision,
        commit.updatedAt,
        commit.finishedAt,
        projectKey,
        runId
      )
    for (const stage of commit.stages) {
      this.#history.upsertStageHistory(projectKey, runId, stage)
    }
    this.#history.appendRunEvent(
      projectKey,
      runId,
      commit.revision,
      commit.status,
      commit.updatedAt
    )
  }
}
