import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { LedgerEntry, LedgerRecord } from '../../shared/ledger'
import { validateLedgerStoreRecord } from '../../shared/ledger-record-validation'
import { formatDecisionId, formatIssueId } from '../../shared/issues/issue-ids'
import type { LedgerConversionSummary } from '../../shared/issues/issue-types'
import type { LedgerCatalog } from '../ledger/ledger-owner-resolution'
import { groupMemberKeys, projectIdentityFor, projectKeyFor } from './issue-project-resolution'
import { writeMeta, type IssueStore, type IssueWriter, type IssueWriteScope } from './issue-store'
import { writeActivity } from './issues-activity'
import {
  ledgerDescription,
  ledgerFiledBy,
  ledgerHistoryActivity,
  ledgerLocation,
  ledgerPriority,
  ledgerStateToStatus,
  ledgerTypeToKind,
  isoToMs,
  textField
} from './issues-ledger-mapping'
import { ensureProject, takeDecisionNumber, takeIssueNumber } from './issues-projects'
import { insertIssueRow } from './issues-writes'

const LAST_CONVERSION_META_KEY = 'last_conversion'
const FROM_GROUP_LABEL = 'from-group'
const ALIAS_LEDGER_SUFFIX_LENGTH = 8
const LEDGER_FILE_PATTERN = /^ledger-.*\.json$/

const LedgerConversionSummarySchema = z.object({
  at: z.number(),
  converted: z.number(),
  skipped: z.number(),
  fromGroup: z.array(z.object({ issueId: z.string(), groupName: z.string() })),
  unplaced: z.array(
    z.object({ ledgerId: z.string(), entryId: z.string().nullable(), reason: z.string() })
  ),
  aliasCollisions: z.array(z.object({ alias: z.string(), storedAs: z.string() }))
})

export type LedgerConversionArgs = {
  directory: string
  catalog: LedgerCatalog
  now: number
  write: IssueWriter
  store: IssueStore
}

export function emptyConversionSummary(at: number): LedgerConversionSummary {
  return { at, converted: 0, skipped: 0, fromGroup: [], unplaced: [], aliasCollisions: [] }
}

export function readLastConversion(store: IssueStore): LedgerConversionSummary | null {
  const raw = store.readMeta(LAST_CONVERSION_META_KEY)
  if (raw === null) {
    return null
  }
  const parsed = LedgerConversionSummarySchema.safeParse(JSON.parse(raw))
  return parsed.success ? parsed.data : null
}

type Placement = { projectKey: string; groupName: string | null } | { reason: string }

function placeLedger(record: LedgerRecord, catalog: LedgerCatalog): Placement {
  const owner = record.owner ?? record.formerOwner
  if (!owner) {
    return { reason: 'Ledger has no owner to place its entries under' }
  }
  if (owner.tier === 'project') {
    const key = projectKeyFor(owner.id)
    return projectIdentityFor(key, catalog)
      ? { projectKey: key, groupName: null }
      : { reason: 'The ledger project is not live' }
  }
  const group = catalog.groups.find((item) => item.id === owner.id)
  if (!group) {
    return { reason: 'The ledger group is not live' }
  }
  const members = groupMemberKeys(group.id, catalog)
  if (members.length === 1) {
    return { projectKey: members[0], groupName: null }
  }
  const firstProject = members.find((key) => key.startsWith('project:'))
  return firstProject
    ? { projectKey: firstProject, groupName: group.name }
    : { reason: 'The ledger group has no project to receive its entries' }
}

function readLedgerFile(directory: string, name: string): LedgerRecord {
  return validateLedgerStoreRecord(JSON.parse(readFileSync(join(directory, name), 'utf8')))
}

function ledgerIdFromFileName(name: string): string {
  const encoded = name.slice('ledger-'.length, -'.json'.length)
  try {
    return decodeURIComponent(encoded)
  } catch {
    return encoded
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Copies ledger entries into Issues without touching the ledger files. Files are read one at a
 * time, entries already recorded in `ledger_conversions` are skipped, and one bad file or entry
 * never blocks the rest.
 */
export function convertLedgers(args: LedgerConversionArgs): LedgerConversionSummary {
  const summary = emptyConversionSummary(args.now)
  let names: string[]
  try {
    names = readdirSync(args.directory)
      .filter((name) => LEDGER_FILE_PATTERN.test(name))
      .sort()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return summary
    }
    summary.unplaced.push({
      ledgerId: '',
      entryId: null,
      reason: `Ledger directory is unreadable: ${errorMessage(error)}`
    })
    return summary
  }
  for (const name of names) {
    let record: LedgerRecord
    try {
      record = readLedgerFile(args.directory, name)
    } catch (error) {
      summary.unplaced.push({
        ledgerId: ledgerIdFromFileName(name),
        entryId: null,
        reason: `Ledger file could not be read: ${errorMessage(error)}`
      })
      continue
    }
    convertRecord(record, args, summary)
  }
  persistSummary(args, summary)
  return summary
}

function persistSummary(args: LedgerConversionArgs, summary: LedgerConversionSummary): void {
  if (summary.converted === 0 && summary.unplaced.length === 0) {
    return
  }
  args.write((scope) => {
    writeMeta(scope.db, LAST_CONVERSION_META_KEY, JSON.stringify(summary))
  })
}

function convertedEntryIds(store: IssueStore, ledgerId: string): Set<string> {
  const rows = store
    .connection()
    .prepare('SELECT entry_id FROM ledger_conversions WHERE ledger_id = ?')
    .all(ledgerId)
  return new Set(rows.map((row) => String(row.entry_id)))
}

function convertRecord(
  record: LedgerRecord,
  args: LedgerConversionArgs,
  summary: LedgerConversionSummary
): void {
  const done = convertedEntryIds(args.store, record.ledgerId)
  const pending = [...record.entries]
    .sort((a, b) => a.sequence - b.sequence)
    .filter((entry) => !done.has(entry.id))
  summary.skipped += record.entries.length - pending.length
  if (pending.length === 0) {
    return
  }
  const placement = placeLedger(record, args.catalog)
  if ('reason' in placement) {
    for (const entry of pending) {
      summary.unplaced.push({
        ledgerId: record.ledgerId,
        entryId: entry.id,
        reason: placement.reason
      })
    }
    return
  }
  const identity = projectIdentityFor(placement.projectKey, args.catalog)
  if (!identity) {
    return
  }
  args.write((scope) => {
    const project = ensureProject(scope, placement.projectKey, identity)
    for (const entry of pending) {
      scope.db.exec('SAVEPOINT convert_entry')
      try {
        convertEntry(scope, record, entry, {
          projectKey: placement.projectKey,
          prefix: project.prefix,
          groupName: placement.groupName,
          summary
        })
        scope.db.exec('RELEASE convert_entry')
        summary.converted += 1
      } catch (error) {
        scope.db.exec('ROLLBACK TO convert_entry')
        scope.db.exec('RELEASE convert_entry')
        summary.unplaced.push({
          ledgerId: record.ledgerId,
          entryId: entry.id,
          reason: `Entry could not be converted: ${errorMessage(error)}`
        })
      }
    }
  })
}

type EntryPlacement = {
  projectKey: string
  prefix: string
  groupName: string | null
  summary: LedgerConversionSummary
}

function convertEntry(
  scope: IssueWriteScope,
  record: LedgerRecord,
  entry: LedgerEntry,
  placement: EntryPlacement
): void {
  const createdAt = isoToMs(entry.createdAt)
  const updatedAt = isoToMs(entry.updatedAt)
  let uid: string
  let displayId: string
  if (entry.type === 'decision') {
    const number = takeDecisionNumber(scope, placement.projectKey)
    displayId = formatDecisionId(placement.prefix, number)
    uid = insertConvertedDecision(scope, entry, placement.projectKey, number)
  } else {
    const number = takeIssueNumber(scope, placement.projectKey)
    displayId = formatIssueId(placement.prefix, number)
    const { status, cancelReason } = ledgerStateToStatus(entry.state)
    uid = insertIssueRow(scope, {
      projectKey: placement.projectKey,
      number,
      kind: ledgerTypeToKind(entry.type),
      title: textField(entry.content, 'title'),
      description: ledgerDescription(entry),
      status,
      cancelReason,
      priority: ledgerPriority(entry.content),
      location: ledgerLocation(entry.content),
      filedBy: ledgerFiledBy(entry),
      labels: placement.groupName ? [FROM_GROUP_LABEL] : [],
      createdAt,
      updatedAt,
      lastTouchedAt: updatedAt
    })
  }
  writeActivity(scope, {
    subjectUid: uid,
    actor: { kind: 'human' },
    type: 'converted',
    body: `Converted from ledger entry ${entry.id}`,
    to: { ledgerId: record.ledgerId, entryId: entry.id }
  })
  for (const draft of ledgerHistoryActivity(entry, uid)) {
    writeActivity(scope, draft)
  }
  storeAlias(scope, placement, record.ledgerId, entry.id, uid)
  scope.db
    .prepare('INSERT INTO ledger_conversions (ledger_id, entry_id, subject_uid) VALUES (?, ?, ?)')
    .run(record.ledgerId, entry.id, uid)
  if (placement.groupName) {
    placement.summary.fromGroup.push({ issueId: displayId, groupName: placement.groupName })
  }
}

function storeAlias(
  scope: IssueWriteScope,
  placement: EntryPlacement,
  ledgerId: string,
  entryId: string,
  uid: string
): void {
  const taken = scope.db
    .prepare('SELECT 1 AS present FROM aliases WHERE project_key = ? AND alias = ? COLLATE NOCASE')
    .get(placement.projectKey, entryId)
  const alias = taken ? `${entryId}@${ledgerId.slice(0, ALIAS_LEDGER_SUFFIX_LENGTH)}` : entryId
  if (taken) {
    placement.summary.aliasCollisions.push({ alias: entryId, storedAs: alias })
  }
  scope.db
    .prepare('INSERT OR IGNORE INTO aliases (project_key, alias, subject_uid) VALUES (?, ?, ?)')
    .run(placement.projectKey, alias, uid)
}

function insertConvertedDecision(
  scope: IssueWriteScope,
  entry: LedgerEntry,
  projectKey: string,
  number: number
): string {
  const uid = randomUUID()
  scope.db
    .prepare(
      `INSERT INTO decisions (uid, project_key, number, title, status, superseded_by_uid, context,
         decision, consequences, related_issue_uids_json, filed_by_json, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, '[]', ?, 1, ?, ?)`
    )
    .run(
      uid,
      projectKey,
      number,
      textField(entry.content, 'title'),
      textField(entry.content, 'status') || 'proposed',
      textField(entry.content, 'context'),
      textField(entry.content, 'decision'),
      textField(entry.content, 'consequences'),
      JSON.stringify(ledgerFiledBy(entry)),
      isoToMs(entry.createdAt),
      isoToMs(entry.updatedAt)
    )
  scope.touch(projectKey)
  return uid
}
