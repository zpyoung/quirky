import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { digest, initialize, transaction, populateHolds } from '../profile.mjs'
import { refusalAt } from './refusal.mjs'
import { checkReferences, inspectSchema, reconcile, sealedChecksum } from './validation.mjs'

const pageSize = 256

function copyTable(source, target, table, progress) {
  const fields = source
    .prepare('SELECT name FROM pragma_table_info(?)')
    .all(table)
    .map((row) => row.name)
  const names = ['rowid', ...fields].join(',')
  const insert = target.prepare(
    `INSERT INTO ${table} (${names}) VALUES (${fields.map(() => '?').join(',')},?)`
  )
  const page = source.prepare(
    `SELECT rowid AS ordinal,* FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`
  )
  const checkpoint = target.prepare('INSERT OR REPLACE INTO progress VALUES (?,?)')
  let after = target.prepare('SELECT ordinal FROM progress WHERE name=?').get(table)?.ordinal ?? 0
  for (;;) {
    const rows = page.all(after, pageSize)
    if (!rows.length) {
      return
    }
    transaction(target, () => {
      for (const row of rows) {
        try {
          insert.run(...Object.values(row))
        } catch (error) {
          throw refusalAt(source, table, row.ordinal, error)
        }
      }
      after = rows.at(-1).ordinal
      checkpoint.run(table, after)
    })
    progress({ phase: 'copy', table, after })
  }
}

function snapshotFiles(target, snapshot) {
  const known = new Map()
  for (const row of target
    .prepare(`SELECT w.project_key,w.slug,r.yaml FROM workflows w
    LEFT JOIN workflow_revisions r ON w.uid=r.workflow_uid AND w.live_rev=r.rev
    WHERE w.archived_at IS NULL`)
    .iterate()) {
    const path = `workflows/${row.project_key.replaceAll(':', '-')}/${row.slug}.yaml`
    if (known.has(path)) {
      throw new Error('Ambiguous workflow path')
    }
    known.set(path, row.yaml === null ? null : digest(row.yaml))
  }
  const write = target.prepare('INSERT OR REPLACE INTO workflow_files VALUES (?,?,?)')
  const read = target.prepare('SELECT content FROM workflow_files WHERE path=?')
  let conflicts = 0
  for (const { relative, hash } of snapshot.files) {
    const mismatch = known.get(relative) !== hash
    if (mismatch) {
      conflicts++
    }
    known.delete(relative)
    write.run(relative, readFileSync(join(snapshot.root, relative)), Number(mismatch))
    if (digest(read.get(relative).content) !== hash) {
      throw new Error('Workflow file changed')
    }
  }
  return { files: snapshot.files.length, conflicts, missing: known.size }
}

function copySequences(source, target) {
  const sequences = source.prepare('SELECT name,seq FROM sqlite_sequence ORDER BY name').all()
  for (const { name, seq } of sequences) {
    if (
      !['workflow_events', 'workflow_change_log'].includes(name) ||
      !Number.isSafeInteger(seq) ||
      seq < target.prepare(`SELECT coalesce(max(id),0) AS last FROM ${name}`).get().last
    ) {
      throw new Error('Invalid sequence')
    }
  }
  target.exec('DELETE FROM sqlite_sequence')
  for (const { name, seq } of sequences) {
    target.prepare('INSERT INTO sqlite_sequence VALUES (?,?)').run(name, seq)
  }
}

export function stage(snapshot, target, report, progress, mappedKeys) {
  const source = snapshot.normalized
  const tables = inspectSchema(source)
  const expected = reconcile(source, tables, true)
  checkReferences(source, tables)
  progress({ phase: 'validated' })
  if (target.prepare('PRAGMA user_version').get().user_version === 0) {
    transaction(target, () => {
      initialize(target)
      target.exec(`DELETE FROM meta;
        CREATE TABLE generation (profile TEXT, fingerprint TEXT, target_version INTEGER);
        CREATE TABLE progress (name TEXT PRIMARY KEY, ordinal INTEGER);`)
      target
        .prepare('INSERT INTO generation VALUES (?,?,?)')
        .run(report.profile, report.fingerprint, report.targetVersion)
    })
  }
  const generation = target.prepare('SELECT * FROM generation').get()
  if (
    generation.profile !== report.profile ||
    generation.fingerprint !== report.fingerprint ||
    generation.target_version !== report.targetVersion
  ) {
    throw new Error('Different staged snapshot')
  }
  for (const table of tables) {
    copyTable(source, target, table, progress)
  }
  const actual = reconcile(target, tables, false)
  if (!isDeepStrictEqual(expected, actual)) {
    throw new Error('Data loss or inconsistent staging')
  }
  checkReferences(target, tables)
  const yaml = snapshotFiles(target, snapshot)
  const unmapped = target
    .prepare('SELECT project_key FROM projects ORDER BY project_key')
    .all()
    .filter((row) => !mappedKeys.has(row.project_key))
    .map((row) => digest(row.project_key))
  progress({ phase: 'reconciled' })
  return transaction(target, () => {
    copySequences(source, target)
    const repaired = target
      .prepare(`WITH bounds AS MATERIALIZED (
      SELECT project_key,
        coalesce((SELECT max(number) FROM issues i WHERE i.project_key=p.project_key),0)+1 AS issue,
        coalesce((SELECT max(number) FROM decisions d WHERE d.project_key=p.project_key),0)+1 AS decision
      FROM projects p)
      UPDATE projects SET next_issue_seq=max(next_issue_seq,b.issue),next_decision_seq=max(next_decision_seq,b.decision)
      FROM bounds b WHERE b.project_key=projects.project_key AND (next_issue_seq<b.issue OR next_decision_seq<b.decision)`)
      .run()
    const review = quarantine(target)
    const receipt = {
      ...report,
      counts: actual.counts,
      checksum: digest(JSON.stringify(actual.checksums)),
      unmapped,
      yaml,
      repaired: repaired.changes,
      review
    }
    target.exec('DROP TABLE progress; DROP TABLE generation')
    receipt.completedAt = Date.now()
    receipt.seal = sealedChecksum(target, receipt)
    target.prepare('INSERT INTO setup VALUES (1,?)').run(JSON.stringify(receipt))
    progress({ phase: 'prepared' })
    return receipt
  })
}

// Preserve the original grants and in-flight state as audit facts, outside all live queues.
function quarantine(db) {
  db.exec(`
    UPDATE event_cursor SET processed=coalesce((SELECT seq FROM sqlite_sequence WHERE name='workflow_change_log'),0);
    INSERT INTO workflow_review SELECT 'rule',uid,json_object('enabled',enabled,'armedAt',armed_at,'pausedReason',paused_reason) FROM workflows WHERE enabled OR armed_at IS NOT NULL;
    UPDATE workflows SET enabled=0,armed_at=NULL,paused_reason='import-review' WHERE enabled OR armed_at IS NOT NULL;
    INSERT INTO workflow_review SELECT 'run',id,json_object('state',state,'reason',state_reason,'preapprovedStep',preapproved_step_id,'plan',preapproved_plan_json)
      FROM workflow_runs WHERE state NOT IN ('done','failed','not_met','dropped','dismissed','canceled') OR preapproved_step_id IS NOT NULL OR preapproved_plan_json IS NOT NULL;
    UPDATE workflow_runs SET state='review',state_reason='import-review' WHERE state NOT IN ('done','failed','not_met','dropped','dismissed','canceled');
    UPDATE workflow_runs SET preapproved_step_id=NULL,preapproved_plan_json=NULL WHERE preapproved_step_id IS NOT NULL OR preapproved_plan_json IS NOT NULL;
    INSERT INTO workflow_review SELECT 'offer',id,json_object('status',status) FROM workflow_offers WHERE status='open';
    UPDATE workflow_offers SET status='review' WHERE status='open';
    INSERT INTO workflow_review SELECT 'step',json_array(run_id,step_id),json_object('state',state,'approvedBy',approved_by_json,'approvedAt',approved_at)
      FROM workflow_steps WHERE state NOT IN ('done','failed');
    UPDATE workflow_steps SET state='review',approved_by_json=NULL,approved_at=NULL WHERE state NOT IN ('done','failed');
    INSERT INTO workflow_review SELECT 'reservation',issue_uid,json_object('holder',holder,'ref',holder_ref,'actor',actor_json,'createdAt',created_at,'expiresAt',expires_at)
      FROM issue_work_reservations;
    DELETE FROM issue_work_reservations;
  `)
  populateHolds(db)
  return db.prepare('SELECT count(*) AS total FROM workflow_review').get().total
}
