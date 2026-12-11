import type { CommandSpec } from '../args'
import { LOCAL_COMMAND_FLAGS } from '../args'

export const PROFILE_STATE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['profile', 'state', 'exports'],
    summary: 'List retained recovery artifacts or export both sides of a diverged downgrade',
    usage: 'quirky profile state exports [--diverged] [--profile-id <id>] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'profile-id', 'diverged'],
    booleanFlags: ['diverged'],
    notes: [
      '--diverged requires Quirky to be stopped. It exports both versions from a quarantined copy without modifying the active profile.'
    ]
  },
  {
    path: ['profile', 'state', 'rollback'],
    destructive: true,
    summary:
      'Repair damaged sections, restore a SQLite backup or retained JSON export, or keep the current JSON or SQLite profile',
    usage:
      'quirky profile state rollback (--repair [--yes] | --backup <id> | --revision <revision> | --current-json | --current-sqlite | --latest-json) [--profile-id <id>] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'repair',
      'yes',
      'revision',
      'backup',
      'current-json',
      'current-sqlite',
      'latest-json',
      'profile-id'
    ],
    notes: [
      '--profile-id selects another profile without changing the active profile. Prepare each profile before installing a JSON-only build.',
      'Quirky must be stopped. Recovery validates the selected artifact and archives the current database family, JSON, and retained recovery artifacts before replacing state.',
      '--repair previews which damaged sections will be replaced, including sections with no readable backup. Re-run with --yes to apply the repair. A copy of the damaged database is archived first.',
      '--backup restores SQLite authority; --revision restores a JSON export for an older compatible runtime.',
      '--latest-json exports the latest SQLite state and restores it as JSON before launching an older JSON-only build. The current database and recovery artifacts are archived.',
      '--current-json keeps the current quirky-data.json, including edits from an older build. It replaces SQLite state without merging; both copies are archived. The next SQLite-capable start imports the selected JSON.',
      '--current-sqlite keeps the current SQLite state and discards JSON edits from an older build. The JSON is archived, then rewritten from SQLite.'
    ],
    examples: [
      'quirky profile state exports',
      'quirky profile state rollback --repair',
      'quirky profile state rollback --repair --yes',
      'quirky profile state rollback --backup <id>',
      'quirky profile state rollback --revision 1',
      'quirky profile state rollback --latest-json',
      'quirky profile state rollback --current-json',
      'quirky profile state rollback --current-sqlite'
    ]
  }
]
