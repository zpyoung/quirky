import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from './evaluations-db'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

function newDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'evaluations-db-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

it('adds the experiment tables to a version 5 database and keeps its rows', () => {
  const directory = newDirectory()
  const before = new EvaluationsDb(directory)
  before.db.exec(`
    INSERT INTO dataset_workspaces (project_key, workspace_id, audience, path, at)
      VALUES ('repo:one', 'workspace-1', 'participant', '/kept', 1);
    DROP TABLE evaluation_documents; DROP TABLE evaluation_states; DROP TABLE evaluation_sends;
    DROP TABLE reviewer_records; ALTER TABLE reviewer_reviews DROP COLUMN tokens_json;
    ALTER TABLE reviewer_reviews DROP COLUMN ended_at;
    PRAGMA user_version = 5;`)
  before.db.close()

  const after = new EvaluationsDb(directory)
  cleanups.unshift(() => after.db.close())
  expect(after.db.prepare('SELECT path FROM dataset_workspaces').all()).toEqual([{ path: '/kept' }])
  const records = readableRecords(after)
  records.putDocument('repo:one', 'plan', 'a'.repeat(64), { trials: 1 }, 1)
  expect(records.document('repo:one', 'plan', 'a'.repeat(64))).toEqual({ trials: 1 })
})

it('refuses a database from a newer release and leaves it as it was', () => {
  const directory = newDirectory()
  const newer = new EvaluationsDb(directory)
  newer.db.exec('PRAGMA user_version = 8')
  newer.db.close()
  for (const _attempt of [1, 2]) {
    expect(() => new EvaluationsDb(directory)).toThrow('Unsupported evaluations database schema v8')
  }
})
