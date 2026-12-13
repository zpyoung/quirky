import { ScopedSqliteDatabase } from '../fork-heimdall/scoped-sqlite-database'
import { z } from 'zod'
import {
  historyRun,
  historyUsage,
  type HistoryRun,
  type HistoryUsage,
  type HistoryCost
} from '../../shared/fork-workstreams/pipeline-history'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { historyProject } from './pipeline-history-delta'

const ledgerSchema = z.strictObject({
  version: z.literal(1),
  ownerHostId: z.string(),
  projectId: z.string(),
  workstreamId: z.string(),
  sequence: z.number().int().nonnegative(),
  runs: z.array(historyRun)
})
type Ledger = z.infer<typeof ledgerSchema>
type Session = HistoryRun['stages'][number]['sessions'][number]
export type ReadPipelineUsage = (sessionId: string) => Promise<HistoryUsage[]>

function merge(target: Ledger, delta: HistoryRun) {
  const old = target.runs.find((r) => r.runId === delta.runId)
  if (!old) {
    target.runs.push(structuredClone(delta))
    return
  }
  const { stages, ...metadata } = delta
  Object.assign(old, { ...metadata, revision: Math.max(old.revision + 1, metadata.revision) })
  for (const stage of stages) {
    const current = old.stages.find((s) => s.stageId === stage.stageId)
    if (!current) {
      old.stages.push(structuredClone(stage))
      continue
    }
    const { sessions, decisions, checks, ...fields } = stage
    Object.assign(current, fields)
    current.checks.push(...checks)
    current.decisions.push(...decisions)
    for (const binding of sessions) {
      const existing = current.sessions.find(
        (s) =>
          s.sessionId === binding.sessionId &&
          s.memberId === binding.memberId &&
          s.startedAt === binding.startedAt &&
          s.round === binding.round &&
          s.role === binding.role
      )
      if (existing) {
        Object.assign(existing, { endedAt: binding.endedAt, outcome: binding.outcome })
      } else {
        current.sessions.push(structuredClone(binding))
      }
    }
  }
}

function sessions(runs: HistoryRun[]) {
  return runs
    .flatMap((r) => r.stages.flatMap((s) => s.sessions))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

export function applyUsage(
  runs: HistoryRun[],
  sessionId: string,
  readings: HistoryUsage[]
): boolean {
  const bindings = sessions(runs).filter((s) => s.sessionId === sessionId)
  let changed = false
  for (const reading of readings) {
    const parsed = historyUsage.safeParse(reading)
    if (!parsed.success) {
      continue
    }
    const existing = bindings.flatMap((s) => s.usage).find((u) => u.sampleId === reading.sampleId)
    if (existing) {
      if (existing.revision >= reading.revision || existing.currency !== reading.currency) {
        continue
      }
      Object.assign(existing, parsed.data)
    } else {
      const target = bindings.findLast(
        (s) =>
          Date.parse(s.startedAt) <= reading.capturedAt &&
          (!s.endedAt || Date.parse(s.endedAt) >= reading.capturedAt)
      )
      if (!target) {
        continue
      }
      target.usage.push(parsed.data)
    }
    changed = true
  }
  return changed
}

export function aggregateCost(costs: HistoryCost[]): HistoryCost {
  const known = costs.filter((c) => c.micros !== null)
  const currency = known[0]?.currency ?? null
  if (!currency || known.some((c) => c.currency !== currency)) {
    return {
      micros: null,
      currency: null,
      quality:
        known.length || costs.some((c) => c.quality === 'partial') ? 'partial' : 'unavailable'
    }
  }
  return {
    currency,
    micros: known.reduce((sum, c) => sum + BigInt(c.micros ?? '0'), 0n).toString(),
    quality:
      known.length !== costs.length || known.some((c) => c.quality === 'partial')
        ? 'partial'
        : known.some((c) => c.quality === 'estimated')
          ? 'estimated'
          : 'reported'
  }
}

export function attemptCosts(runs: HistoryRun[]): Map<Session, HistoryCost> {
  const high = new Map<string, number>()
  const result = new Map<Session, HistoryCost>()
  for (const s of sessions(runs)) {
    const amounts = s.usage
      .toSorted((a, b) => a.capturedAt - b.capturedAt)
      .map((sample) => {
        const key = JSON.stringify([s.sessionId, sample.currency])
        const before = high.get(key) ?? 0
        high.set(key, Math.max(before, sample.micros))
        return {
          currency: sample.currency,
          micros: String(Math.max(0, sample.micros - before)),
          quality: sample.quality
        }
      })
    result.set(s, aggregateCost(amounts))
  }
  return result
}

export class PipelineHistoryStore {
  private readonly db: ScopedSqliteDatabase
  constructor(
    directory: string,
    private hostId: string
  ) {
    this.db = new ScopedSqliteDatabase({
      profileDirectory: directory,
      supportsInMemory: false,
      subdirectory: 'history',
      filename: 'pipelines.sqlite',
      schemaVersion: 1,
      busyTimeoutMs: 50,
      missingDirectoryMessage: 'Missing pipeline profile',
      readOnlyMessage: 'A newer host wrote this pipeline history',
      migrations: [
        'CREATE TABLE streams (host TEXT NOT NULL,project TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(host,project,id))'
      ]
    })
  }
  close() {
    this.db.close()
  }
  private load(project: string, id: string): Ledger | undefined {
    const row = this.db
      .connection()
      .prepare('SELECT body FROM streams WHERE host=? AND project=? AND id=?')
      .get(this.hostId, project, id)
    if (!row) {
      return undefined
    }
    const data = ledgerSchema.parse(JSON.parse(z.string().parse(row.body)))
    if (
      data.projectId !== project ||
      data.ownerHostId !== this.hostId ||
      data.workstreamId !== id ||
      data.runs.some((r) => r.workstreamId !== id)
    ) {
      throw new Error('History scope mismatch')
    }
    return data
  }
  private update(project: string, id: string, mutate: (data: Ledger) => boolean) {
    this.db.assertWritable()
    const db = this.db.connection()
    db.exec('BEGIN IMMEDIATE')
    try {
      const data = this.load(project, id) ?? {
        version: 1 as const,
        ownerHostId: this.hostId,
        projectId: project,
        workstreamId: id,
        sequence: 0,
        runs: []
      }
      const changed = mutate(data)
      if (changed) {
        db.prepare(
          'INSERT INTO streams(host,project,id,body) VALUES(?,?,?,?) ON CONFLICT(host,project,id) DO UPDATE SET body=excluded.body'
        ).run(this.hostId, project, id, JSON.stringify(ledgerSchema.parse(data)))
      }
      db.exec('COMMIT')
      return changed
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  read(project: string) {
    const runs: HistoryRun[] = []
    let degraded = false
    try {
      const rows = this.db
        .connection()
        .prepare('SELECT id FROM streams WHERE host=? AND project=?')
        .all(this.hostId, project)
      for (const row of rows) {
        try {
          runs.push(...(this.load(project, z.string().parse(row.id))?.runs ?? []))
        } catch {
          degraded = true
        }
      }
    } catch {
      degraded = true
    }
    return { runs, degraded }
  }
  drain(record: Workstream): boolean {
    const { pipelineHistory: state, id, ownerHostId } = record
    const project = historyProject(record)
    if (!project || !state?.pending.length) {
      return true
    }
    if (ownerHostId !== this.hostId) {
      return false
    }
    try {
      this.update(project, id, (data) => {
        for (const delta of state.pending) {
          if (data.sequence >= delta.sequence) {
            continue
          }
          if (
            data.sequence + 1 !== delta.sequence ||
            delta.runs.some((r) => r.workstreamId !== id)
          ) {
            throw new Error('History sequence mismatch')
          }
          for (const run of delta.runs) {
            merge(data, run)
          }
          data.sequence = delta.sequence
        }
        return true
      })
      return true
    } catch {
      console.warn('[workstreams] Pipeline history unavailable, keeping pending changes', id)
      return false
    }
  }
  async capture(project: string, id: string, read: ReadPipelineUsage) {
    const initial = this.load(project, id)
    if (!initial) {
      return false
    }
    const readings = new Map<string, HistoryUsage[]>()
    for (const session of sessions(initial.runs)) {
      if (!readings.has(session.sessionId)) {
        readings.set(session.sessionId, await read(session.sessionId).catch(() => []))
      }
    }
    // Re-read after awaiting journals so a concurrent drain can never be overwritten.
    return this.update(project, id, (latest) => {
      let changed = false
      for (const [sessionId, usage] of readings) {
        if (applyUsage(latest.runs, sessionId, usage)) {
          changed = true
        }
      }
      if (changed) {
        for (const run of latest.runs) {
          run.revision++
        }
      }
      return changed
    })
  }
}
