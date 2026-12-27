import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readableRecords } from '../records/readable-records.fixture'
import { withoutWorkEvidence } from './earlier-database.fixture'
import { EvaluationsDb } from './evaluations-db'
import { MIGRATIONS } from './evaluations-migrations'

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
  withoutWorkEvidence(before)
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

it('adds verified work to a version 7 database and remembers the folders of its reviewers', () => {
  const directory = newDirectory()
  const before = new EvaluationsDb(directory)
  withoutWorkEvidence(before)
  before.db.exec(`
    INSERT INTO dataset_workspaces (project_key, workspace_id, audience, path, at) VALUES
      ('repo:one', 'workspace-1', 'participant', '/kept', 1),
      ('repo:one', 'workspace-2', 'evaluator', '/tests', 2);
    INSERT INTO reviewer_reviews (project_key, review_id, position, experiment_id, task_id, arm_id,
        repeat, workspace_id, host_workspace_id)
      VALUES ('repo:one', 'review', 0, 'experiment', 'task', 'a', 0, 'workspace-1', 'folder-1');`)
  before.db.close()

  const after = new EvaluationsDb(directory)
  cleanups.unshift(() => after.db.close())
  expect(
    after.db.prepare('SELECT path, host_workspace_id FROM dataset_workspaces ORDER BY at').all()
  ).toEqual([
    { path: '/kept', host_workspace_id: 'folder-1' },
    { path: '/tests', host_workspace_id: null }
  ])
  expect(after.db.prepare('SELECT * FROM work_records').all()).toEqual([])
})

it('refuses a database from a newer release and leaves it as it was', () => {
  const directory = newDirectory()
  const newer = new EvaluationsDb(directory)
  newer.db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`)
  newer.db.close()
  for (const _attempt of [1, 2]) {
    expect(() => new EvaluationsDb(directory)).toThrow(
      `Unsupported evaluations database schema v${MIGRATIONS.length + 1}`
    )
  }
})
