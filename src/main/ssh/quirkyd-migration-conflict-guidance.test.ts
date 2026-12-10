import { describe, expect, it } from 'vitest'
import { quirkydMigrationConflictGuidance } from './quirkyd-migration-conflict-guidance'

const NO_DESKTOP_STEP = [
  'project_group_id',
  'folder_workspace_id',
  'dormant_id',
  'dormant_focus',
  'client_state',
  'close_intent_destination',
  'snapshot_destination'
]

describe('quirkyd migration conflict guidance', () => {
  // Why no UI words here: this text also reaches clients that have no plain SSH terminal.
  it('names the code for every conflict retrying can’t clear, and no client-only action', () => {
    for (const kind of NO_DESKTOP_STEP) {
      const text = quirkydMigrationConflictGuidance(
        new Error(`quirkyd_migration_${kind}_conflict:ui:workspaceHostScope`)
      )
      expect(text).toContain('Retrying won’t clear it.')
      expect(text).not.toContain('plain SSH')
      expect(text).toContain(`quirkyd_migration_${kind}_conflict`)
    }
  })

  it('keeps the specific way out where the desktop has one', () => {
    expect(
      quirkydMigrationConflictGuidance(
        new Error('quirkyd_migration_repository_path_conflict:/home/me/app')
      )
    ).toContain('remove that project from this desktop and connect again')
  })

  it('is null for anything that is not a conflict', () => {
    expect(quirkydMigrationConflictGuidance(new Error('ECONNRESET'))).toBeNull()
  })
})
