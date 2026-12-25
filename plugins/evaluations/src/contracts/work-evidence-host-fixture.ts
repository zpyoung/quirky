import type { Context, WorkEvidenceRecord } from '@quirky/plugin-sdk'
import { canonicalDigest } from '../evidence/canonical-digest'
import type { EvaluationsDb } from '../store/evaluations-db'
import { importWork } from '../work-evidence/work-import'
import { readWork } from '../work-evidence/work-evidence-commands'
import { WorkEvidenceStore } from '../work-evidence/work-evidence-store'

/** Answers as the host's `workEvidence@1` does, from records that a test changes. */
export class WorkEvidenceHostFixture {
  readonly records = new Map<string, WorkEvidenceRecord>()
  readonly erased = new Set<string>()
  readonly holdings: string[][] = []
  reads: string[] = []
  isAvailable = true
  withheld = 0
  /** How many records one read has room for. */
  room = 10
  now = Date.parse('2026-08-02T00:00:00.000Z')
  readonly store: WorkEvidenceStore

  constructor(
    private readonly db: EvaluationsDb,
    private readonly project: string
  ) {
    this.store = new WorkEvidenceStore(db, project)
  }

  readonly workEvidence: Context['workEvidence'] = {
    list: async ({ holding, cursor }) => {
      this.holdings.push([...holding])
      if (!this.isAvailable) {
        return { state: 'unavailable' }
      }
      const heads = [...this.records.values()]
        .map((record) => ({ id: record.id, revision: canonicalDigest('fixture', record) }))
        .toSorted((left, right) => (left.id < right.id ? -1 : 1))
        .filter(({ id }) => cursor === undefined || id > cursor)
      const page = heads.slice(0, 2)
      return {
        state: 'ok',
        records: page,
        withheld: this.withheld,
        drop: holding.filter((collection) => this.erased.has(collection)),
        cursor: page.length < heads.length ? (page.at(-1)?.id ?? null) : null
      }
    },
    read: async ({ ids }) => {
      if (!this.isAvailable) {
        return { state: 'unavailable' }
      }
      const asked = ids.slice(0, this.room)
      this.reads.push(...asked)
      const found = asked.flatMap((id) => this.records.get(id) ?? [])
      return {
        state: 'ok',
        records: found.map((record) => ({
          revision: canonicalDigest('fixture', record),
          record: structuredClone(record)
        })),
        gone: asked.filter((id) => !this.records.has(id)),
        rest: ids.slice(this.room)
      }
    }
  }

  put(...records: WorkEvidenceRecord[]): void {
    records.forEach((record) => this.records.set(record.id, record))
  }

  import(deadline = Infinity) {
    return importWork(this, this.db, this.project, { now: () => this.now, deadline })
  }

  /** What the panel would show now. */
  work() {
    const { tasks, report } = readWork(this.db, this.project)
    return { tasks, report, total: report.work }
  }
}
