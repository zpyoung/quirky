import { randomUUID } from 'node:crypto'
import { sanitizeAgentSessionAttachmentName } from '../../shared/agent-session-attachments'
import {
  ISSUE_ATTACHMENT_MAX_PER_ISSUE,
  type IssueAttachment,
  type IssueAttachmentChunk
} from '../../shared/issues/issue-attachments'
import { IssuesError } from '../../shared/issues/issues-error'
import type { IssueRecord } from '../../shared/issues/issue-types'
import type {
  IssueAttachmentAppend,
  IssueAttachmentStart
} from '../../shared/rpc-contract/issues-params'
import type Database from '../sqlite/sync-database'
import type { IssueWriteScope } from './issue-store'
import { readText, readNumber } from './issues-row-mapping'
import { touchIssueRow } from './issues-writes'

const STAGE_TTL_MS = 15 * 60_000
const MAX_STAGED_ATTACHMENTS = 2 * ISSUE_ATTACHMENT_MAX_PER_ISSUE

export function beginIssueAttachment(
  scope: IssueWriteScope,
  projectKey: string,
  owner: string,
  input: IssueAttachmentStart
): IssueAttachment {
  scope.db
    .prepare('DELETE FROM issue_attachments WHERE issue_uid IS NULL AND updated_at <= ?')
    .run(scope.now - STAGE_TTL_MS)
  const count = scope.db
    .prepare('SELECT COUNT(*) AS count FROM issue_attachments WHERE issue_uid IS NULL')
    .get()
  if (count && readNumber(count, 'count') >= MAX_STAGED_ATTACHMENTS) {
    throw new IssuesError('unavailable', 'Too many issue attachments are uploading on this host')
  }
  const id = randomUUID()
  const name = sanitizeAgentSessionAttachmentName(input.name)
  scope.db
    .prepare(`INSERT INTO issue_attachments (id, project_key, uploader, name, byte_length, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, projectKey, owner, name, input.byteLength, scope.now)
  return { id, name, byteLength: input.byteLength }
}

function requireStage(scope: IssueWriteScope, id: string, owner: string) {
  const row = scope.db
    .prepare(`SELECT project_key, byte_length, received_length FROM issue_attachments
    WHERE id = ? AND uploader = ? AND issue_uid IS NULL AND updated_at > ?`)
    .get(id, owner, scope.now - STAGE_TTL_MS)
  if (!row) {
    throw new IssuesError('not_found', 'Issue attachment upload is no longer available')
  }
  return row
}

export function appendIssueAttachment(
  scope: IssueWriteScope,
  owner: string,
  input: IssueAttachmentAppend
): void {
  const row = requireStage(scope, input.attachmentId, owner)
  const received = readNumber(row, 'received_length')
  const bytes = Buffer.from(input.contentBase64, 'base64')
  const next = received + bytes.byteLength
  if (
    input.offset !== received ||
    bytes.byteLength === 0 ||
    next > readNumber(row, 'byte_length')
  ) {
    throw new IssuesError(
      'invalid_argument',
      'Issue attachment chunk is out of order or exceeds the file size'
    )
  }
  scope.db
    .prepare(
      'INSERT INTO issue_attachment_chunks (attachment_id, byte_offset, content) VALUES (?, ?, ?)'
    )
    .run(input.attachmentId, received, bytes)
  scope.db
    .prepare('UPDATE issue_attachments SET received_length = ?, updated_at = ? WHERE id = ?')
    .run(next, scope.now, input.attachmentId)
}

export function abortIssueAttachment(scope: IssueWriteScope, id: string, owner: string): void {
  scope.db
    .prepare('DELETE FROM issue_attachments WHERE id = ? AND uploader = ? AND issue_uid IS NULL')
    .run(id, owner)
}

export function attachIssueFiles(
  scope: IssueWriteScope,
  issue: IssueRecord,
  ids: readonly string[],
  owner: string
): void {
  const count = scope.db
    .prepare('SELECT COUNT(*) AS count FROM issue_attachments WHERE issue_uid = ?')
    .get(issue.uid)
  if (ids.length + (count ? readNumber(count, 'count') : 0) > ISSUE_ATTACHMENT_MAX_PER_ISSUE) {
    throw new IssuesError(
      'invalid_argument',
      `An issue can have at most ${ISSUE_ATTACHMENT_MAX_PER_ISSUE} attachments`
    )
  }
  const commit = scope.db.prepare(
    'UPDATE issue_attachments SET issue_uid = ?, uploader = NULL, updated_at = ? WHERE id = ?'
  )
  for (const id of ids) {
    const row = requireStage(scope, id, owner)
    if (
      readText(row, 'project_key') !== issue.projectKey ||
      readNumber(row, 'received_length') !== readNumber(row, 'byte_length')
    ) {
      throw new IssuesError(
        'invalid_argument',
        'The attachment upload is incomplete or belongs to a different project'
      )
    }
    commit.run(issue.uid, scope.now, id)
  }
  touchIssueRow(scope, issue)
}

export function listIssueAttachments(db: Database.Database, issueUid: string): IssueAttachment[] {
  return db
    .prepare(
      'SELECT id, name, byte_length FROM issue_attachments WHERE issue_uid = ? ORDER BY rowid'
    )
    .all(issueUid)
    .map((row) => ({
      id: readText(row, 'id'),
      name: readText(row, 'name'),
      byteLength: readNumber(row, 'byte_length')
    }))
}

export function readIssueAttachmentChunk(
  db: Database.Database,
  issueUid: string,
  id: string,
  offset: number
): IssueAttachmentChunk {
  const attachment = db
    .prepare('SELECT byte_length FROM issue_attachments WHERE issue_uid = ? AND id = ?')
    .get(issueUid, id)
  if (!attachment) {
    throw new IssuesError('not_found', 'Issue attachment was not found')
  }
  const size = readNumber(attachment, 'byte_length')
  if (size === 0 && offset === 0) {
    return { contentBase64: '', nextOffset: null }
  }
  const content = db
    .prepare(
      'SELECT content FROM issue_attachment_chunks WHERE attachment_id = ? AND byte_offset = ?'
    )
    .get(id, offset)?.content
  if (!(content instanceof Uint8Array) || offset >= size) {
    throw new IssuesError(
      'invalid_argument',
      'Issue attachment chunk does not exist at this offset'
    )
  }
  const next = offset + content.byteLength
  return {
    contentBase64: Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString(
      'base64'
    ),
    nextOffset: next < size ? next : null
  }
}

export function removeIssueAttachment(
  scope: IssueWriteScope,
  issue: IssueRecord,
  id: string
): void {
  const result = scope.db
    .prepare('DELETE FROM issue_attachments WHERE issue_uid = ? AND id = ?')
    .run(issue.uid, id)
  if (Number(result.changes) > 0) {
    touchIssueRow(scope, issue)
  }
}
