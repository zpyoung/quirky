import { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import { IssueListQuerySchema } from './issues-params'

const page = IssueListQuerySchema.omit({ target: true, limit: true })
  .extend({
    projectKey: z.string(),
    before: z.number().int().positive().optional()
  })
  .strict()

export function inbox(db: DatabaseSync, projectKey: string, input: unknown) {
  const filters = page.parse(input)
  if (filters.projectKey !== projectKey) {
    throw new Error('scope_denied')
  }
  const rows = db
    .prepare(`WITH f AS (SELECT json(?) AS q)
 SELECT p.prefix||'-'||i.number id,i.number,i.title,i.status,i.priority,i.kind,i.revision,i.uid,i.last_touched_at touched,
  (SELECT group_concat(l.name,', ') FROM issue_labels il JOIN labels l
   ON l.name_lower=il.name_lower AND l.project_key=i.project_key WHERE il.issue_uid=i.uid) labels
 FROM issues i JOIN projects p USING(project_key) CROSS JOIN f
 WHERE i.project_key=? AND i.number<?
 AND (q->'status' IS NULL OR i.status IN (SELECT value FROM json_each(q,'$.status')))
 AND (q->'priority' IS NULL OR i.priority IN (SELECT value FROM json_each(q,'$.priority')))
 AND (q->'kind' IS NULL OR i.kind IN (SELECT value FROM json_each(q,'$.kind')))
 AND (q->'label' IS NULL OR EXISTS(SELECT 1 FROM issue_labels il WHERE il.issue_uid=i.uid
   AND il.name_lower IN (SELECT lower(value) FROM json_each(q,'$.label'))))
 AND (q->'filedBy' IS NULL OR (CASE WHEN i.filed_by_json->>'kind'='human' THEN 'human' ELSE 'agent' END)
   IN (SELECT value FROM json_each(q,'$.filedBy')))
 AND (q->>'worktreeId' IS NULL OR i.worked_by_json->>'worktreeId'=q->>'worktreeId' OR
   EXISTS(SELECT 1 FROM links l WHERE l.issue_uid=i.uid AND
   coalesce(l.work_json->>'worktreeId',l.work_json->>'$.session.worktreeId')=q->>'worktreeId'))
 AND (q->>'text' IS NULL OR instr(lower(i.title||' '||i.description||' '||p.prefix||'-'||i.number||' '||coalesce(labels,'')),lower(q->>'text'))>0)
 AND (coalesce(q->>'readyOnly',0)=0 OR (i.status='todo' AND NOT EXISTS(
   SELECT 1 FROM relations r JOIN issues b ON b.uid=r.from_uid
   WHERE r.to_uid=i.uid AND b.project_key=i.project_key AND r.kind='blocks' AND b.status NOT IN ('done','canceled'))))
 ORDER BY i.number DESC LIMIT 41`)
    .all(JSON.stringify(filters), projectKey, filters.before ?? Number.MAX_SAFE_INTEGER)
  return { items: rows.slice(0, 40), before: rows.length > 40 ? rows[39].number : null }
}

export function notices(db: DatabaseSync, key: string, input: unknown) {
  const { before } = z
    .strictObject({ projectKey: z.literal(key), before: z.string().min(1).optional() })
    .parse(input)
  const rows = db
    .prepare(
      `SELECT id,kind,payload,created FROM workflow_notices
       WHERE project_key=? AND (? IS NULL OR (created,id)<(
         SELECT created,id FROM workflow_notices WHERE project_key=? AND id=?
       ))
       ORDER BY created DESC,id DESC LIMIT 31`
    )
    .all(key, before ?? null, key, before ?? null)
  return { items: rows.slice(0, 30), before: rows.length > 30 ? rows[29].id : null }
}
