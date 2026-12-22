import {
  findUnfinishedQuirkydMigration,
  listQuirkydMigrationSourceCutovers
} from '../../ssh/quirkyd-migration-cutover-journal'

/**
 * Whether an earlier version left a move into this server unfinished. Only that version can finish
 * it, so nothing may restart, update or roll back the server under it. Throws on an unreadable
 * journal: a move we cannot read is not "none".
 */
export function hasIncompleteManagedQuirkydMigration(
  userDataPath: string,
  environmentId: string
): boolean {
  return listQuirkydMigrationSourceCutovers(userDataPath).some(
    (cutover) =>
      cutover.destinationEnvironmentId === environmentId &&
      findUnfinishedQuirkydMigration(userDataPath, cutover.sshTargetId) !== null
  )
}
