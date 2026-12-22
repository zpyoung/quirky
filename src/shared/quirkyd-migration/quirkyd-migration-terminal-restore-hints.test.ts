import { describe, expect, it } from 'vitest'
import {
  MAX_QUIRKYD_MIGRATION_TERMINAL_RESTORE_HINTS,
  parseQuirkydMigrationTerminalRestoreHintsText
} from './quirkyd-migration-terminal-restore-hints'
import { QUIRKYD_MIGRATION_BLOB_KIND_CONTRACTS } from './quirkyd-migration-blob-transfer'

const MAX_BYTES = QUIRKYD_MIGRATION_BLOB_KIND_CONTRACTS['terminal-restore-hints'].maxBytes
const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function document(hints: unknown[]): unknown {
  return { version: 1, hints }
}

function parseDocument(value: unknown) {
  return parseQuirkydMigrationTerminalRestoreHintsText(JSON.stringify(value))
}

describe('terminal restore hints document', () => {
  it('accepts stable pane keys with absolute POSIX folders and drops unknown fields', () => {
    expect(
      parseDocument({
        version: 1,
        hints: [{ paneKey: PANE_KEY, cwd: '/home/me/src', extra: true }],
        futureField: 1
      })
    ).toEqual({ version: 1, hints: [{ paneKey: PANE_KEY, cwd: '/home/me/src' }] })
  })

  it.each([
    ['a legacy numeric pane id', 'tab-1:3'],
    ['a key without a tab', ':11111111-1111-4111-8111-111111111111'],
    ['a key with two separators', 'a:b:11111111-1111-4111-8111-111111111111'],
    ['an over-long key', `${'t'.repeat(200)}:11111111-1111-4111-8111-111111111111`]
  ])('refuses %s', (_label, paneKey) => {
    expect(() => parseDocument(document([{ paneKey, cwd: '/home' }]))).toThrow(
      'quirkyd_migration_terminal_restore_hint_pane_key_invalid'
    )
  })

  it.each([
    ['a relative folder', 'src/app'],
    ['a double-slash folder', '//server/share/home'],
    ['a drive-letter folder', 'C:\\Users\\me'],
    ['a folder with NUL', '/home/\0me'],
    ['an over-long folder', `/${'a'.repeat(4096)}`]
  ])('refuses %s', (_label, cwd) => {
    expect(() => parseDocument(document([{ paneKey: PANE_KEY, cwd }]))).toThrow(
      'quirkyd_migration_terminal_restore_hint_cwd_invalid'
    )
  })

  it('refuses duplicate panes, too many hints, other versions and non-JSON', () => {
    const hint = { paneKey: PANE_KEY, cwd: '/home' }
    expect(() => parseDocument(document([hint, hint]))).toThrow(
      'quirkyd_migration_terminal_restore_hint_duplicate'
    )
    expect(() =>
      parseDocument(
        document(
          Array.from({ length: MAX_QUIRKYD_MIGRATION_TERMINAL_RESTORE_HINTS + 1 }, () => hint)
        )
      )
    ).toThrow('quirkyd_migration_terminal_restore_hints_invalid')
    expect(() => parseDocument({ version: 2, hints: [] })).toThrow(
      'quirkyd_migration_terminal_restore_hints_invalid'
    )
    expect(() => parseQuirkydMigrationTerminalRestoreHintsText('{')).toThrow(
      'quirkyd_migration_terminal_restore_hints_not_json'
    )
  })

  it('refuses text over the blob cap before parsing it', () => {
    expect(() => parseQuirkydMigrationTerminalRestoreHintsText(' '.repeat(MAX_BYTES + 1))).toThrow(
      'quirkyd_migration_terminal_restore_hints_too_large'
    )
  })
})
