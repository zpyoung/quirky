import type { EvaluationsDb } from '../store/evaluations-db'
import { EvaluationRecords, type RecordSeal } from './evaluation-records'

/** Stores plain JSON, so a test can read and damage a row. */
export const readableSeal: RecordSeal = { seal: (text) => text, unseal: (stored) => stored }

export const readableRecords = (store: Pick<EvaluationsDb, 'db' | 'transaction'>) =>
  new EvaluationRecords(store, readableSeal)
