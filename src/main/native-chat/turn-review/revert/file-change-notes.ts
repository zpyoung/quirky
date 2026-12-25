// What a chat owes its agent about files a revert changed: kept on the journal database until a
// send carrying it is accepted, and put ahead of that send for the agent only.

import type { AgentJournalMessageItem } from '../../../../shared/agent-session-journal-types'
import type Database from '../../../sqlite/sync-database'
import type { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'
import type { AttachedFileChangeNote, AttachFileChangeNote } from '../snapshots/file-change-note'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_file_change_notes (
  session_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  paths TEXT NOT NULL,
  PRIMARY KEY (session_id, note_id)
);
`

const LISTED_MAX = 200

/** A file name is data: nothing in one may end its line or hide what it says. */
export function quotedFileName(name: string): string {
  return JSON.stringify(name).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => `\\u${character.codePointAt(0)!.toString(16).padStart(4, '0')}`
  )
}

function listed(names: readonly string[], separator: string, format: (name: string) => string) {
  const shown = names.slice(0, LISTED_MAX).map(format).join(separator)
  const more = names.length - LISTED_MAX
  return more > 0 ? `${shown}${separator}and ${more} more` : shown
}

/** The status row the person reads in the chat. */
export function fileChangeStatusText(
  change: 'reverted' | 'left-by-failed-revert',
  names: readonly string[]
): string {
  const files = listed(names, ', ', (name) => quotedFileName(name).slice(1, -1))
  const what =
    change === 'reverted'
      ? `Reverted changes in ${files}.`
      : `A revert failed and left these files changed: ${files}.`
  return `${what} Pi will be told with your next message.`
}

function noteText(names: readonly string[]): string {
  return [
    'Note from Quirky (the app, not the user): a revert changed files in this workspace since your last message. Read a file again before relying on what you remember of it. Each name is a JSON string:',
    listed(names, '\n', (name) => `- ${quotedFileName(name)}`)
  ].join('\n')
}

function withNote(body: AgentJournalMessageItem, note: string): AgentJournalMessageItem {
  const words = body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  return {
    ...body,
    blocks: [
      { type: 'text', text: words.length > 0 ? `${note}\n\n${words.join('\n')}` : note },
      ...body.blocks.filter((block) => block.type !== 'text')
    ]
  }
}

function pathsOf(value: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(String(value))
    return Array.isArray(parsed) ? parsed.filter((path) => typeof path === 'string') : []
  } catch {
    return []
  }
}

export class FileChangeNotes {
  private prepared: Database.Database | null = null

  constructor(private readonly database: () => JournalHostDatabase) {}

  private db(): Database.Database | null {
    const { db, readOnly, isClosed } = this.database()
    if (readOnly || isClosed) {
      return null
    }
    if (this.prepared !== db) {
      db.exec(SCHEMA)
      this.prepared = db
    }
    return db
  }

  /** `noteId` names one revert, so writing it again changes nothing. */
  add(sessionId: string, noteId: string, paths: readonly string[]): void {
    this.db()
      ?.prepare(
        'INSERT OR REPLACE INTO journal_file_change_notes (session_id, note_id, paths) VALUES (?, ?, ?)'
      )
      .run(sessionId, noteId, JSON.stringify(paths))
  }

  /** Drops what a purged chat was owed. Throws when it could not, so the caller can try again. */
  forget(sessionId: string): void {
    this.db()?.prepare('DELETE FROM journal_file_change_notes WHERE session_id=?').run(sessionId)
  }

  readonly attach: AttachFileChangeNote = (sessionId, body): AttachedFileChangeNote | null => {
    const rows =
      this.db()
        ?.prepare(
          'SELECT note_id, paths FROM journal_file_change_notes WHERE session_id=? ORDER BY rowid'
        )
        .all(sessionId) ?? []
    const names = [...new Set(rows.flatMap((row) => pathsOf(row.paths)))]
    if (names.length === 0) {
      return null
    }
    // only what this send carries: a note added while it is on its way stays owed
    const carried = rows.map((row) => ({ noteId: String(row.note_id), paths: pathsOf(row.paths) }))
    return {
      body: withNote(body, noteText(names)),
      markSent: async () => {
        const remove = this.db()?.prepare(
          'DELETE FROM journal_file_change_notes WHERE session_id=? AND note_id=?'
        )
        for (const { noteId } of carried) {
          remove?.run(sessionId, noteId)
        }
        return async () =>
          carried.forEach(({ noteId, paths }) => this.add(sessionId, noteId, paths))
      }
    }
  }
}
