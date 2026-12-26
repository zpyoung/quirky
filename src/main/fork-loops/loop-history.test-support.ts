import { expect } from 'vitest'
import type { LoopRecord } from '../../shared/plugins/loop-history'
import { LoopBudgetStore } from './loop-budget-store'
import type { LoopDatabase } from './loop-database'
import { LoopHistory } from './loop-history'

export const PROJECT = 'project:p1'

export const everything = (): boolean => true

export function historyOf(database: LoopDatabase): LoopHistory {
  return new LoopHistory(database, new LoopBudgetStore(database))
}

export function pageOf(database: LoopDatabase, cursor?: string, limit = 25) {
  return historyOf(database).list({ projectKey: PROJECT, cursor, limit }, everything)
}

/** The only loop's record, which must carry the revision the list names. */
export function recordOf({ database }: { database: LoopDatabase }): LoopRecord {
  const [item] = pageOf(database).items
  const record = historyOf(database).read({ projectKey: PROJECT, id: item?.id ?? '' }, everything)
  expect(record.revision).toBe(item?.revision)
  return record
}
