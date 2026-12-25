import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { DatasetProblem, type CaseStore, type StoredCase } from './case-store'
import { areNearDuplicates, caseFingerprint } from './case-similarity'

export const PARTITIONS = ['development', 'validation', 'holdout'] as const
export type Partition = (typeof PARTITIONS)[number]
export const partitionSchema = z.enum(PARTITIONS)

/** A floor against obvious overclaiming, not a statistical power calculation. */
export const HOLDOUT_FLOOR = { families: 3, defects: 5, controls: 5 } as const

const shortfallSchema = z.strictObject({
  partition: partitionSchema,
  reason: z.enum(['empty', 'unpaired_family', 'too_few_cases', 'answers_published']),
  detail: z.string().nullable()
})
const freezeRow = z.object({
  freeze_id: z.string(),
  number: z.number(),
  shortfalls_json: z.string().transform((text) => z.array(shortfallSchema).parse(JSON.parse(text))),
  by: z.string(),
  at: z.number()
})
const memberRow = z.object({
  case_key: z.string(),
  revision: z.number(),
  digest: z.string(),
  partition: partitionSchema
})

export type Shortfall = z.infer<typeof shortfallSchema>
export type FreezeMember = {
  caseKey: string
  revision: number
  digest: string
  partition: Partition
}
export type Freeze = {
  freezeId: string
  number: number
  by: string
  at: number
  /** Any shortfall makes the set exploratory: good for trying things out, not for claims. */
  shortfalls: Shortfall[]
  members: FreezeMember[]
}

function sameOrigin(a: StoredCase, b: StoredCase): string | null {
  // One commit can fix unrelated issues, so only the other sources tie two cases together.
  const shared = a.facts.provenance.sources.find(
    (source) =>
      source.kind !== 'commit' &&
      b.facts.provenance.sources.some(
        (other) =>
          other.kind === source.kind &&
          other.id === source.id &&
          (source.kind !== 'issue' || a.facts.repository === b.facts.repository)
      )
  )
  return shared ? `${shared.kind} ${shared.id}` : null
}

type Placed = { item: StoredCase; partition: Partition }

function assertDisjoint(chosen: readonly Placed[], usedBefore: readonly Placed[]): void {
  const all = [...chosen, ...usedBefore]
  const prints = all.map(({ item }) => item.body && caseFingerprint(item.body))
  for (const [index, { item, partition }] of chosen.entries()) {
    for (const [later, other] of all.entries()) {
      const learnedFrom = PARTITIONS.indexOf(other.partition) < PARTITIONS.indexOf(partition)
      if (
        later <= index ||
        other.partition === partition ||
        (later >= chosen.length && !learnedFrom)
      ) {
        continue
      }
      const pair = `${item.facts.title} / ${other.item.facts.title}`
      const origin = sameOrigin(item, other.item)
      if (origin) {
        throw new DatasetProblem('related_across_partitions', `${pair} (${origin})`)
      }
      const [print, otherPrint] = [prints[index], prints[later]]
      if (print && otherPrint && areNearDuplicates(print, otherPrint)) {
        throw new DatasetProblem('duplicate_across_partitions', pair)
      }
    }
  }
}

/** A case a search could have learned from can't measure what the search produced. */
function assertStillUnseen(
  item: StoredCase,
  partition: Partition,
  known: readonly StoredCase[],
  placedBefore: ReadonlyMap<string, Partition>
): void {
  if (partition === 'development') {
    return
  }
  if (item.exposures.some(({ kind }) => kind !== 'published')) {
    throw new DatasetProblem('case_retired', item.facts.title)
  }
  const learnedFrom = known.some((other) => {
    const used = placedBefore.get(other.caseKey)
    return (
      other.facts.family === item.facts.family &&
      used !== undefined &&
      PARTITIONS.indexOf(used) < PARTITIONS.indexOf(partition)
    )
  })
  if (learnedFrom) {
    throw new DatasetProblem('family_already_used', item.facts.family)
  }
}

function findShortfalls(chosen: readonly Placed[]): Shortfall[] {
  return PARTITIONS.flatMap((partition): Shortfall[] => {
    const items = chosen.filter((entry) => entry.partition === partition).map(({ item }) => item)
    if (items.length === 0) {
      return [{ partition, reason: 'empty', detail: null }]
    }
    const families = [...new Set(items.map(({ facts }) => facts.family))]
    const labels = (family: string) =>
      new Set(items.filter(({ facts }) => facts.family === family).map(({ facts }) => facts.label))
    const count = (label: string) => items.filter(({ facts }) => facts.label === label).length
    const [defects, controls] = [count('defect'), count('clean-control')]
    const found: Shortfall[] = families
      .filter((family) => labels(family).size < 2)
      .map((family) => ({ partition, reason: 'unpaired_family', detail: family }))
    if (
      partition === 'holdout' &&
      (families.length < HOLDOUT_FLOOR.families ||
        defects < HOLDOUT_FLOOR.defects ||
        controls < HOLDOUT_FLOOR.controls)
    ) {
      found.push({
        partition,
        reason: 'too_few_cases',
        detail: `${families.length}/${HOLDOUT_FLOOR.families} families, ${defects}/${HOLDOUT_FLOOR.defects} defects, ${controls}/${HOLDOUT_FLOOR.controls} controls`
      })
    }
    if (
      partition !== 'development' &&
      items.some(({ exposures }) => exposures.some(({ kind }) => kind === 'published'))
    ) {
      found.push({ partition, reason: 'answers_published', detail: null })
    }
    return found
  })
}

export class FamilyPartitions {
  constructor(private readonly cases: CaseStore) {}

  /** Whole families move together. What is frozen never changes; new cases need a new freeze. */
  freeze(assignment: Readonly<Record<string, Partition>>, by: string): Freeze {
    const { store, projectKey } = this.cases
    return store.transaction(() => {
      const known = this.cases.list()
      const chosen = known.flatMap((item) => {
        const partition = Object.hasOwn(assignment, item.facts.family)
          ? assignment[item.facts.family]
          : undefined
        return partition && item.status === 'admitted' && item.verified === 'passed'
          ? [{ item, partition }]
          : []
      })
      if (chosen.length === 0) {
        throw new DatasetProblem('nothing_to_freeze')
      }
      const placedBefore = this.earliestPartitions()
      const usedBefore = known.flatMap((item) => {
        const partition = placedBefore.get(item.caseKey)
        return partition && !chosen.some((entry) => entry.item === item)
          ? [{ item, partition }]
          : []
      })
      for (const { item, partition } of chosen) {
        assertStillUnseen(item, partition, known, placedBefore)
      }
      assertDisjoint(chosen, usedBefore)
      const freezeId = `freeze-${randomUUID()}`
      const number = (this.list()[0]?.number ?? 0) + 1
      const shortfalls = findShortfalls(chosen)
      store.db
        .prepare(
          `INSERT INTO dataset_freezes(project_key, freeze_id, number, shortfalls_json, by, at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(projectKey, freezeId, number, JSON.stringify(shortfalls), by, Date.now())
      for (const { item, partition } of chosen) {
        store.db
          .prepare(
            `INSERT INTO dataset_freeze_cases(project_key, freeze_id, case_key, revision, digest,
               partition) VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(projectKey, freezeId, item.caseKey, item.revision, item.digest, partition)
      }
      return this.get(freezeId)
    })
  }

  /** Newest first. */
  list(): Freeze[] {
    return this.cases.store.db
      .prepare(
        `SELECT freeze_id, number, shortfalls_json, by, at FROM dataset_freezes
         WHERE project_key = ? ORDER BY number DESC`
      )
      .all(this.cases.projectKey)
      .map((row) => freezeRow.parse(row))
      .map((row) => ({
        freezeId: row.freeze_id,
        number: row.number,
        by: row.by,
        at: row.at,
        shortfalls: row.shortfalls_json,
        members: this.members(row.freeze_id)
      }))
  }

  get(freezeId: string): Freeze {
    const found = this.list().find((freeze) => freeze.freezeId === freezeId)
    if (!found) {
      throw new DatasetProblem('freeze_not_found')
    }
    return found
  }

  private members(freezeId: string): FreezeMember[] {
    return this.cases.store.db
      .prepare(
        `SELECT case_key, revision, digest, partition FROM dataset_freeze_cases
         WHERE project_key = ? AND freeze_id = ? ORDER BY case_key`
      )
      .all(this.cases.projectKey, freezeId)
      .map((row) => memberRow.parse(row))
      .map(({ case_key: caseKey, ...member }) => ({ caseKey, ...member }))
  }

  /** The least protected partition that each case was ever in. */
  private earliestPartitions(): Map<string, Partition> {
    const earliest = new Map<string, Partition>()
    for (const { caseKey, partition } of this.list().flatMap(({ members }) => members)) {
      const other = earliest.get(caseKey)
      if (!other || PARTITIONS.indexOf(partition) < PARTITIONS.indexOf(other)) {
        earliest.set(caseKey, partition)
      }
    }
    return earliest
  }
}
