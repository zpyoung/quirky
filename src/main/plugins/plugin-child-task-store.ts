import { z } from 'zod'
import {
  CHILD_TASKS_VERSION,
  describeChildTasks,
  foldChildTasks,
  heldWorkspaces,
  type ChildTaskEvent,
  type ChildTaskOutcome,
  type ChildTaskTree
} from '../../packages/plugin-sdk/child-tasks'
import { workflowKey } from '../../shared/plugins/plugin-job-contract'
import { sessionChildRoot } from '../../shared/plugins/session-children'
import type { ScopedSqliteDatabase } from '../fork-heimdall/scoped-sqlite-database'
import { rawWorkspaceId } from './plugin-session-workspaces'
import type { WorkflowIdentity } from './plugin-workflow-store'

type Database = ReturnType<ScopedSqliteDatabase['connection']>

const RETAINED = 30 * 86_400_000
const OPEN_LIMIT = 1000
// Leaves room for later evidence in the store's 1 MiB answers.
const MAX_ATTACHED_BYTES = 512 * 1024

// Additive tables at store version 1, so an older host can still write the file.
export const childTaskTables = `
CREATE TABLE IF NOT EXISTS child_trees(
  owner TEXT NOT NULL, project TEXT NOT NULL, root TEXT NOT NULL,
  plugin TEXT NOT NULL, state TEXT NOT NULL, tree TEXT NOT NULL, updated INTEGER NOT NULL,
  PRIMARY KEY(owner,project,root)) STRICT;
CREATE TABLE IF NOT EXISTS child_attempts(
  owner TEXT NOT NULL, project TEXT NOT NULL, root TEXT NOT NULL,
  child TEXT NOT NULL, attempt INTEGER NOT NULL, operation TEXT NOT NULL,
  lease TEXT, workspace TEXT, held INTEGER NOT NULL,
  PRIMARY KEY(owner,project,operation)) STRICT;
CREATE INDEX IF NOT EXISTS child_attempts_root ON child_attempts(owner,project,root,child);
CREATE INDEX IF NOT EXISTS child_attempts_held ON child_attempts(workspace) WHERE held=1;
`

const owned = { owner: z.string().optional() }
const childEvent = z.custom<ChildTaskEvent>((value) => typeof value === 'object' && value !== null)
const foldInput = sessionChildRoot.extend({ ...owned, events: z.array(childEvent) })
const operationInput = z.strictObject({
  projectKey: sessionChildRoot.shape.projectKey,
  operationId: workflowKey
})
const holdersInput = z.strictObject({ workspaceIds: z.array(z.string()) })
const savedTree = z.custom<ChildTaskTree>(
  (value) => typeof value === 'object' && value !== null && 'version' in value
)

export type ChildTaskRoot = { owner?: string; projectKey: string; rootId: string }
export type ChildAttemptRecord = {
  childId: string
  attempt: number
  opId: string
  state: string
  proof: string | null
  sessionId: string | null
  workspaceId: string | null
  leaseId: string | null
  cancelRequested: boolean
}
export type ChildWorkspaceHolder = Required<ChildTaskRoot> & {
  pluginKey: string
  leaseId: string | null
  workspaceId: string
}

type Key = [string, string, string]

function ownerOf(identity: WorkflowIdentity, projectKey: string): string {
  if (!identity.waits?.projects.includes(projectKey)) {
    throw new Error('scope_denied')
  }
  return identity.waits.owner
}

function readTree(db: Database, key: Key): ChildTaskTree | null {
  const row = db
    .prepare('SELECT tree FROM child_trees WHERE owner=? AND project=? AND root=?')
    .get(...key)
  if (!row) {
    return null
  }
  const tree = savedTree.parse(JSON.parse(z.string().parse(row.tree)))
  if (tree.version !== CHILD_TASKS_VERSION) {
    throw new Error('unsupported_schema')
  }
  return tree
}

function attemptsOf(tree: ChildTaskTree): ChildAttemptRecord[] {
  return Object.values(tree.children).flatMap(({ id, workspaceId, leaseId, attempts }) =>
    attempts.map(({ attempt, opId, state, proof, sessionId, cancelRequestedAt }) => ({
      childId: id,
      attempt,
      opId,
      state,
      proof,
      sessionId,
      workspaceId,
      leaseId,
      cancelRequested: cancelRequestedAt !== null
    }))
  )
}

/** What one tree can't see about the others. A replay skips it, since its tree already agreed. */
function crossTreeProblem(db: Database, key: Key, event: ChildTaskEvent) {
  const [owner, project, root] = key
  if (event.type === 'open') {
    const nested = db
      .prepare('SELECT 1 FROM child_attempts WHERE owner=? AND project=? AND child=? LIMIT 1')
      .get(owner, project, root)
    return nested ? 'cycle' : null
  }
  if (event.type !== 'attach') {
    return null
  }
  const { child, opId } = event
  if (
    db
      .prepare('SELECT 1 FROM child_trees WHERE owner=? AND project=? AND root=?')
      .get(owner, project, child.id)
  ) {
    return 'cycle'
  }
  if (
    db
      .prepare(
        'SELECT 1 FROM child_attempts WHERE owner=? AND project=? AND operation=? AND root<>?'
      )
      .get(owner, project, opId, root)
  ) {
    return 'operation-mismatch'
  }
  const busy =
    child.writes &&
    child.workspaceId !== null &&
    db
      .prepare(
        `SELECT 1 FROM child_attempts WHERE held=1 AND workspace=?
        AND NOT (owner=? AND project=? AND root=?)`
      )
      .get(rawWorkspaceId(child.workspaceId), ...key)
  return busy ? 'workspace-busy' : null
}

function isKnown(tree: ChildTaskTree | null, event: ChildTaskEvent) {
  return event.type === 'attach'
    ? tree !== null && attemptsOf(tree).some(({ opId }) => opId === event.opId)
    : tree !== null
}

function applyEvent(
  db: Database,
  key: Key,
  tree: ChildTaskTree | null,
  event: ChildTaskEvent
): { tree: ChildTaskTree | null; outcome: ChildTaskOutcome } {
  const problem = isKnown(tree, event) ? null : crossTreeProblem(db, key, event)
  if (problem) {
    return { tree, outcome: { ok: false, reason: problem } }
  }
  const folded = foldChildTasks(tree, event)
  const isTooLarge =
    event.type === 'attach' &&
    folded.outcome.ok &&
    Buffer.byteLength(JSON.stringify(folded.tree)) > MAX_ATTACHED_BYTES
  return isTooLarge ? { tree, outcome: { ok: false, reason: 'limit-exceeded' } } : folded
}

function saveTree(db: Database, key: Key, pluginKey: string, tree: ChildTaskTree, now: number) {
  db.prepare(
    `INSERT INTO child_trees VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(owner,project,root) DO UPDATE
      SET state=excluded.state,tree=excluded.tree,updated=excluded.updated`
  ).run(...key, pluginKey, tree.state, JSON.stringify(tree), now)
  const held = new Set(
    heldWorkspaces(tree).map(({ childId, attempt }) => JSON.stringify([childId, attempt]))
  )
  db.prepare('DELETE FROM child_attempts WHERE owner=? AND project=? AND root=?').run(...key)
  const insert = db.prepare('INSERT INTO child_attempts VALUES(?,?,?,?,?,?,?,?,?)')
  for (const { childId, attempt, opId, leaseId, workspaceId } of attemptsOf(tree)) {
    insert.run(
      ...key,
      childId,
      attempt,
      opId,
      leaseId,
      workspaceId === null ? null : rawWorkspaceId(workspaceId),
      held.has(JSON.stringify([childId, attempt])) ? 1 : 0
    )
  }
}

function admitTree(db: Database, owner: string, now: number) {
  for (const table of ['child_attempts', 'child_trees']) {
    db.prepare(
      `DELETE FROM ${table} WHERE (owner,project,root) IN (
        SELECT owner,project,root FROM child_trees WHERE state='closed' AND updated<=?)`
    ).run(now - RETAINED)
  }
  const open = db
    .prepare("SELECT count(*) AS n FROM child_trees WHERE owner=? AND state<>'closed'")
    .get(owner)
  if (Number(open?.n) >= OPEN_LIMIT) {
    throw new Error('quota_exceeded')
  }
}

/** Only the host names an owner: to look at the work another plugin left in a workspace. */
export function foldSavedChildTasks(
  db: Database,
  identity: WorkflowIdentity,
  input: unknown,
  now: number
) {
  const { owner, projectKey, rootId, events } = foldInput.parse(input)
  const key: Key = [owner ?? ownerOf(identity, projectKey), projectKey, rootId]
  const saved = readTree(db, key)
  let tree = saved
  const outcomes: ChildTaskOutcome[] = []
  for (const event of events) {
    const applied = applyEvent(db, key, tree, event)
    outcomes.push(applied.outcome)
    tree = applied.tree
  }
  if (tree && tree !== saved) {
    if (!saved) {
      admitTree(db, key[0], now)
    }
    saveTree(db, key, identity.pluginKey, tree, now)
  }
  return {
    outcomes,
    children: tree && describeChildTasks(tree),
    attempts: tree ? attemptsOf(tree) : []
  }
}

/** The attempt that reserved this launch operation, or null when nothing did. */
export function childAttemptFor(
  db: Database,
  identity: WorkflowIdentity,
  input: unknown
): ChildAttemptRecord | null {
  const { projectKey, operationId } = operationInput.parse(input)
  const owner = ownerOf(identity, projectKey)
  const row = db
    .prepare('SELECT root FROM child_attempts WHERE owner=? AND project=? AND operation=?')
    .get(owner, projectKey, operationId)
  const tree = row ? readTree(db, [owner, projectKey, z.string().parse(row.root)]) : null
  return (tree && attemptsOf(tree).find(({ opId }) => opId === operationId)) ?? null
}

/** Everyone's children that may still write to these workspaces. */
export function childWorkspaceHolders(db: Database, input: unknown) {
  const ids = holdersInput.parse(input).workspaceIds.map(rawWorkspaceId)
  return db
    .prepare(
      `SELECT DISTINCT a.owner,a.project AS projectKey,a.root AS rootId,t.plugin AS pluginKey,
        a.lease AS leaseId,a.workspace AS workspaceId
      FROM child_attempts a JOIN child_trees t USING(owner,project,root)
      WHERE a.held=1 AND a.workspace IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(ids))
}

export function purgeChildTasks(db: Database, identity: WorkflowIdentity) {
  if (identity.waits) {
    db.prepare('DELETE FROM child_attempts WHERE owner=?').run(identity.waits.owner)
    db.prepare('DELETE FROM child_trees WHERE owner=?').run(identity.waits.owner)
  }
}
