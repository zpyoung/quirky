import type { AgentUsageSample } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { runCostSchema } from '../contracts/pipelines-exports-v1'
import type { PipelinesDb } from '../store/pipelines-db'
import {
  attributeSessionCosts,
  usageSessionKeys,
  type StageSessionCost,
  type StageSessionUse
} from './usage-cost-rollup'

const sessionUseRows = z.array(
  z.object({
    run_id: z.string(),
    stage_id: z.string(),
    session_id: z.string(),
    started_at: z.string()
  })
)
const projectKeyRows = z.array(z.object({ project_key: z.string() }))
const usageSampleRows = z.array(
  z.object({
    session_id: z.string(),
    captured_at: z.number(),
    micros: z.string().nullable(),
    currency: z.string().nullable(),
    quality: runCostSchema.shape.quality
  })
)
const sampleRow = z.object({ sample_id: z.string(), captured_at: z.number() }).optional()

export type RunCosts = { costs: StageSessionCost[]; uses: StageSessionUse[] }

/** Where usage reading resumes: the sample `expected` next, and `earlier` cursors to retreat to. */
export type UsageResumePoint = {
  cursor: string | undefined
  expected: { sampleId: string; capturedAt: number } | null
  earlier: (string | undefined)[]
}

// Not the older `usage_cursor:` key, so samples a previous version saved too early are read again.
const USAGE_CURSOR_KEY = 'usage_read_to:'

/** The host's usage samples for agent sessions, and which stage of which run each one belongs to. */
export class UsageSampleStore {
  constructor(private readonly store: PipelinesDb) {}

  /** Saves host usage samples; a repeated or older revision of a sample changes nothing. */
  save(projectKey: string, samples: readonly AgentUsageSample[]): void {
    const own = samples.filter((sample) => sample.projectKey === projectKey)
    if (own.length === 0) {
      return
    }
    this.store.transaction(() => {
      const upsert = this.store.db.prepare(
        `INSERT INTO usage_samples(
           project_key, sample_id, session_id, agent, model,
           revision, captured_at, micros, currency, quality
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key, sample_id) DO UPDATE SET
           model = excluded.model,
           revision = excluded.revision,
           captured_at = excluded.captured_at,
           micros = excluded.micros,
           currency = excluded.currency,
           quality = excluded.quality
         WHERE excluded.revision >= usage_samples.revision`
      )
      for (const sample of own) {
        upsert.run(
          projectKey,
          sample.sampleId,
          sample.sessionId,
          sample.agent,
          sample.model,
          sample.revision,
          sample.capturedAt,
          sample.micros,
          sample.currency,
          sample.quality
        )
      }
    })
  }

  resumePoint(projectKey: string): UsageResumePoint {
    const saved = this.store.getMeta(`${USAGE_CURSOR_KEY}${projectKey}`) ?? undefined
    const { db } = this.store
    const last = saved
      ? sampleRow.parse(
          db
            .prepare(
              'SELECT sample_id, captured_at FROM usage_samples WHERE project_key = ? AND sample_id = ?'
            )
            .get(projectKey, saved)
        )
      : undefined
    if (!last) {
      return { cursor: saved, expected: null, earlier: saved ? [undefined] : [] }
    }
    const before = sampleRow.parse(
      db
        .prepare(
          `SELECT sample_id, captured_at FROM usage_samples
           WHERE project_key = ?1
             AND (captured_at < ?2 OR (captured_at = ?2 AND sample_id < ?3))
           ORDER BY captured_at DESC, sample_id DESC LIMIT 1`
        )
        .get(projectKey, last.captured_at, last.sample_id)
    )
    // Only a session's newest turn can still change, so a sample with a later one stays put.
    const settled = sampleRow.parse(
      db
        .prepare(
          `SELECT sample_id, captured_at FROM usage_samples AS sample
           WHERE project_key = ?1 AND captured_at < ?2 AND EXISTS (
             SELECT 1 FROM usage_samples AS later
             WHERE later.project_key = sample.project_key
               AND later.session_id = sample.session_id
               AND later.captured_at > sample.captured_at
           )
           ORDER BY captured_at DESC, sample_id DESC LIMIT 1`
        )
        .get(projectKey, last.captured_at)
    )
    return {
      cursor: before?.sample_id,
      expected: { sampleId: last.sample_id, capturedAt: last.captured_at },
      earlier: settled ? [settled.sample_id, undefined] : [undefined]
    }
  }

  setCursor(projectKey: string, cursor: string): void {
    this.store.setMeta(`${USAGE_CURSOR_KEY}${projectKey}`, cursor)
  }

  /**
   * Matches samples to stages when read, not when saved: a sample can arrive before its session is
   * recorded, and a member's session can report usage under another project. Other runs that shared a
   * session with the given ones are included, because they split its cost.
   */
  runCosts(projectKey: string, runIds: readonly string[]): RunCosts {
    const { db } = this.store
    const uses = sessionUseRows
      .parse(
        db
          .prepare(
            `SELECT stage.run_id, stage.stage_id,
                    json_extract(session.value, '$.sessionId') AS session_id,
                    json_extract(session.value, '$.startedAt') AS started_at
             FROM run_history_stages AS stage, json_each(stage.sessions_json) AS session
             WHERE stage.project_key = ?1
               AND json_extract(session.value, '$.sessionId') IN (
                 SELECT json_extract(own.value, '$.sessionId')
                 FROM run_history_stages AS wanted, json_each(wanted.sessions_json) AS own
                 WHERE wanted.project_key = ?1
                   AND wanted.run_id IN (SELECT value FROM json_each(?2))
               )`
          )
          .all(projectKey, JSON.stringify(runIds))
      )
      .map((row) => ({
        runId: row.run_id,
        stageId: row.stage_id,
        sessionId: row.session_id,
        startedMs: Date.parse(row.started_at) || 0
      }))
      .sort((a, b) => a.startedMs - b.startedMs)
    const projectKeys = projectKeyRows
      .parse(db.prepare('SELECT DISTINCT project_key FROM usage_samples').all())
      .map((row) => row.project_key)
    const keysBySession = new Map(
      uses.map((use) => [use.sessionId, usageSessionKeys(use.sessionId, projectKeys)])
    )
    const samples = usageSampleRows.parse(
      db
        .prepare(
          `SELECT session_id, captured_at, micros, currency, quality FROM usage_samples
           WHERE project_key IN (SELECT value FROM json_each(?))
             AND session_id IN (SELECT value FROM json_each(?))
           ORDER BY captured_at, sample_id`
        )
        .all(JSON.stringify(projectKeys), JSON.stringify([...keysBySession.values()].flat()))
    )
    const newestAt = new Map(samples.map((sample) => [sample.session_id, sample.captured_at]))
    const usesByKey = new Map<string, StageSessionUse[]>()
    for (const use of uses) {
      // A repository moved to another project reports the same session again under that project.
      const [key] = (keysBySession.get(use.sessionId) ?? []).toSorted(
        (a, b) => (newestAt.get(b) ?? -1) - (newestAt.get(a) ?? -1)
      )
      if (key) {
        const known = usesByKey.get(key)
        if (known) {
          known.push(use)
        } else {
          usesByKey.set(key, [use])
        }
      }
    }
    return { costs: attributeSessionCosts(samples, usesByKey), uses }
  }
}
