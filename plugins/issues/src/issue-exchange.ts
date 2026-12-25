import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { resolveCapture } from './captured-records'
import { exportRecord } from './exported-records'
import { formatIssueId } from './issue-ids'
import { findSubjectUid } from './issues-lookup'
import { readNumber, readText, requireIssue } from './issues-row-mapping'
import { ISSUE_STATUSES, type IssueRecord } from './issue-types'
import { transaction } from './profile.mjs'
import { IssuesError } from './issues-error'

export const token = z.string().min(1).max(180)
export const revision = z.number().int().nonnegative()
const page = { cursor: revision.default(0), limit: z.number().int().min(1).max(50).default(25) }
export const referenceSchema = z.strictObject({
  uid: token,
  id: token,
  revision,
  projectKey: z.string().min(1)
})
export function referenceOf({ uid, id, revision, projectKey }: IssueRecord) {
  return referenceSchema.parse({ uid, id, revision, projectKey })
}

// Install after publication so historical activity can never enter the change stream.
export function installExchange(db: DatabaseSync) {
  if (
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='notice_history'").get()
  ) {
    return
  }
  transaction(db, () => {
    db.exec(`
 CREATE TABLE IF NOT EXISTS workflow_notices (
   project_key TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,payload TEXT NOT NULL,created INTEGER NOT NULL,
   PRIMARY KEY(project_key,id)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS run_history ON workflow_runs(project_key,created_at);
 CREATE INDEX IF NOT EXISTS event_history ON workflow_events(project_key,id);
 CREATE INDEX IF NOT EXISTS notice_history ON workflow_notices(project_key,created,id);
 CREATE TABLE IF NOT EXISTS workflow_alerts (
   project_key TEXT NOT NULL, id TEXT NOT NULL, subject TEXT, due INTEGER NOT NULL,
   PRIMARY KEY(project_key,id)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS pending_alerts ON workflow_alerts(project_key,due);
 CREATE TABLE IF NOT EXISTS work_intents (
  project_key TEXT NOT NULL, operation TEXT NOT NULL, subject TEXT NOT NULL, payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL, digest TEXT NOT NULL UNIQUE, reservation TEXT, reference TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','uncertain','applied','refused')),
  PRIMARY KEY(project_key,operation)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS requests (
  project_key TEXT NOT NULL, consumer TEXT NOT NULL, operation TEXT NOT NULL,
  authority TEXT NOT NULL, action TEXT NOT NULL, digest TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL, base_revision INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','applied','refused')), result TEXT,
  PRIMARY KEY(project_key,consumer,operation)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS pending_requests ON requests(project_key,status,expires_at);
 CREATE TABLE IF NOT EXISTS issue_events(
  project_key TEXT NOT NULL, seq INTEGER NOT NULL, uid TEXT NOT NULL, event_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY(project_key,seq)
 ) STRICT;
 CREATE TRIGGER IF NOT EXISTS publish_activity AFTER INSERT ON activity BEGIN
  INSERT INTO issue_events(project_key,seq,uid,event_id)
  SELECT i.project_key,coalesce((SELECT max(seq) FROM issue_events WHERE project_key=i.project_key),0)+1,i.uid,new.id
   FROM issues i WHERE i.uid=new.subject_uid;
 END;`)
  })
}

export function lastEvent(db: DatabaseSync, key: string) {
  return Number(
    db.prepare('SELECT max(seq) AS current FROM issue_events WHERE project_key=?').get(key)
      ?.current ?? 0
  )
}

export function scopedIssue(db: DatabaseSync, key: string, uid: string) {
  if (!db.prepare('SELECT 1 FROM issues WHERE project_key=? AND uid=?').get(key, uid)) {
    throw new IssuesError('not_found', 'Unknown issue')
  }
  return requireIssue(db, uid)
}

const summary = referenceSchema.extend({ title: z.string(), status: z.enum(ISSUE_STATUSES) })
const event = referenceSchema.extend({ seq: revision, eventId: token })
export function readExchange(db: DatabaseSync, key: string, method: string, input: unknown) {
  if (method === 'lookup') {
    const ref = z
      .union([z.strictObject({ uid: token }), z.strictObject({ id: token })])
      .parse(input)
    const uid = 'uid' in ref ? ref.uid : findSubjectUid(db, ref.id, [key], 'issue')
    const issue = scopedIssue(db, key, uid)
    return summary.parse({ ...referenceOf(issue), title: issue.title, status: issue.status })
  }
  if (method === 'capture') {
    return resolveCapture(db, key, input)
  }
  if (method === 'record') {
    return exportRecord(db, key, input)
  }
  if (method === 'changes') {
    const { cursor, limit } = z.strictObject(page).parse(input)
    const rows = db
      .prepare(`SELECT e.seq,e.event_id,i.uid,i.number,i.revision,p.prefix
   FROM issue_events e JOIN issues i ON i.uid=e.uid AND e.project_key=i.project_key
   JOIN projects p ON p.project_key=i.project_key
   WHERE e.project_key=? AND e.seq>? ORDER BY e.seq LIMIT ?`)
      .all(key, cursor, limit)
    const items = rows.map((row) =>
      event.parse({
        uid: row.uid,
        id: formatIssueId(readText(row, 'prefix'), readNumber(row, 'number')),
        revision: row.revision,
        projectKey: key,
        seq: row.seq,
        eventId: row.event_id
      })
    )
    return { items, cursor: items.at(-1)?.seq ?? cursor }
  }
  if (method !== 'search') {
    throw new Error('unsupported_contract')
  }
  const { cursor, limit, text } = z
    .strictObject({ ...page, text: z.string().max(256).default('') })
    .parse(input)
  const rows = db
    .prepare(`SELECT i.uid,i.number,i.revision,i.title,i.status,p.prefix
  FROM issues i JOIN projects p ON p.project_key=i.project_key
  WHERE i.project_key=? AND i.number>? AND (instr(lower(i.title),lower(?))>0
    OR instr(lower(i.description),lower(?))>0 OR instr(lower(p.prefix||'-'||i.number),lower(?))>0)
  ORDER BY i.number LIMIT ?`)
    .all(key, cursor, text, text, text, limit + 1)
  const items = rows.slice(0, limit).map((row) =>
    summary.parse({
      uid: row.uid,
      id: formatIssueId(readText(row, 'prefix'), readNumber(row, 'number')),
      revision: row.revision,
      projectKey: key,
      status: row.status,
      title: row.title
    })
  )
  return { items, cursor: rows.length > limit ? rows[limit - 1]?.number : null }
}
