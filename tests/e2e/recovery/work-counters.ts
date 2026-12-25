import { join } from 'node:path'
import { PipelineRunStore } from '../../../plugins/pipelines/src/engine/run-store'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import type { PluginRecoveryHost } from './plugin-recovery-host'

/** Read from each plugin's own stored records and from the agent boundary, never from replies. */
export type WorkCounters = {
  runsCreated: number
  /** Sessions a stored Pipeline run names as its worker. */
  sessionsBoundToRuns: number
  /** Sessions a stored Workstream names, as orchestrator or worker. */
  sessionsBoundToWorkstreams: number
  /** Times a launch reached the agent boundary, including replays that started nothing. */
  launchRequests: number
  sessionsStarted: number
  promptsDelivered: number
}

export function readRuns(host: PluginRecoveryHost, projectKey: string) {
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    const runs = new PipelineRunStore(db)
    return runs.history
      .listRuns(projectKey, { limit: 25 })
      .runs.flatMap(({ runId }) => runs.getRun(projectKey, runId) ?? [])
  } finally {
    db.db.close()
  }
}

/** Where Pipelines has read to in the Workstreams answers, or null before it saves a place. */
export function readAnswerCursor(host: PluginRecoveryHost, projectKey: string): string | null {
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    const saved = new PipelineRunStore(db).getReceipt<{ cursor: string }>(
      projectKey,
      'scope-events',
      'scope.events.cursor'
    )
    return saved?.result?.cursor ?? null
  } finally {
    db.db.close()
  }
}

/** Puts the saved place where an older backup or a reset feed would leave it. */
export function writeAnswerCursor(
  host: PluginRecoveryHost,
  projectKey: string,
  cursor: string | null
): void {
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    new PipelineRunStore(db).saveReceipt(
      projectKey,
      'scope-events',
      'scope.events.cursor',
      'committed',
      {},
      cursor === null ? null : { cursor },
      Date.now()
    )
  } finally {
    db.db.close()
  }
}

/** Fails every save of the place, as an exit between a run and its cursor does, until undone. */
export function blockAnswerCursor(host: PluginRecoveryHost): () => void {
  const run = (sql: string) => {
    const db = new PipelinesDb(host.dataDirectory('pipelines'))
    try {
      db.db.exec(sql)
    } finally {
      db.db.close()
    }
  }
  run(`CREATE TRIGGER block_answer_cursor BEFORE INSERT ON effect_receipts
       WHEN NEW.kind = 'scope.events.cursor' BEGIN SELECT RAISE(ABORT, 'blocked'); END`)
  return () => run('DROP TRIGGER block_answer_cursor')
}

export function readWorkstreams(host: PluginRecoveryHost, projectKey: string) {
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  try {
    return db.listWorkstreams(projectKey, { includeArchived: true, includeRestricted: true })
  } finally {
    db.close()
  }
}

export function countWork(host: PluginRecoveryHost, projectKey: string): WorkCounters {
  const runs = readRuns(host, projectKey)
  const workstreams = readWorkstreams(host, projectKey)
  const bound = (ids: (string | null)[]) => new Set(ids.filter((id) => id !== null)).size
  return {
    runsCreated: runs.length,
    sessionsBoundToRuns: bound(
      runs
        .flatMap((run) => Object.values(run.stages))
        .flatMap((stage) => stage.sessions.map(({ sessionId }) => sessionId))
    ),
    sessionsBoundToWorkstreams: bound(
      workstreams.flatMap((ws) => [
        ws.orchestratorSessionId,
        ...ws.sessions.map(({ sessionId }) => sessionId)
      ])
    ),
    launchRequests: host.agents.launchRequests,
    sessionsStarted: host.agents.sessions.size,
    promptsDelivered: host.agents.sends.length
  }
}

/** Fails for a coordinator that says work started when nothing is there to do it. */
export function assertStartedWorkHasOneSession(
  reported: 'started' | 'not-started',
  counters: WorkCounters
): void {
  const { runsCreated, sessionsBoundToRuns, sessionsStarted } = counters
  if (reported === 'started' && (sessionsBoundToRuns !== 1 || sessionsStarted !== 1)) {
    throw new Error(
      `Reported started with ${runsCreated} run, ${sessionsBoundToRuns} bound and ${sessionsStarted} started sessions`
    )
  }
}
