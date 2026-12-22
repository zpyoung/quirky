/**
 * Read side of the journals an earlier build left when it moved an SSH host's projects onto its
 * managed quirkyd: one owner-only file per move beside the profile. Nothing writes them now. They
 * say which of this desktop's rows the server already took, so those stay hidden, and whether a
 * move stopped halfway. A missing journal must never look like "no move"; an unreadable one throws.
 */
import { z } from 'zod'
import { listEnvironments } from '../../shared/runtime-environment-store'
import {
  createMigrationJournalDirectory,
  orderMigrationJournalChain
} from '../persistence/migrating-quirkyd-catalog/migration-journal-directory'

const RowIds = z.array(z.string())
const Rows = z.array(z.object({ id: z.string() }))

// Why loose: older and newer builds write fields this build never reads.
const CutoverSchema = z.object({
  version: z.literal(1),
  migrationId: z.string().min(1).max(128),
  phase: z.enum(['source-fenced', 'destination-staged', 'destination-committed', 'source-retired']),
  startedAt: z.string().datetime(),
  destinationEnvironmentId: z.string().min(1),
  sshTargetId: z.string().min(1),
  supersedesMigrationId: z.string().min(1).optional(),
  linkedRepositoryIds: RowIds.optional(),
  linkedFolderWorkspaceIds: RowIds.optional(),
  keptRepositoryIds: RowIds.optional(),
  keptFolderWorkspaceIds: RowIds.optional(),
  manifest: z.object({ payload: z.object({ repositories: Rows, folderWorkspaces: Rows }) })
})

export type QuirkydMigrationSourceCutover = z.infer<typeof CutoverSchema>

class QuirkydMigrationCutoverJournalUnreadableError extends Error {
  constructor(detail: string) {
    super(`The migration journal cannot be read, so the SSH host stays fenced: ${detail}`)
    this.name = 'QuirkydMigrationCutoverJournalUnreadableError'
  }
}

const unreadable = (detail: string): Error =>
  new QuirkydMigrationCutoverJournalUnreadableError(detail)

const journals = createMigrationJournalDirectory({
  directoryName: 'quirkyd-migration-cutovers',
  maxFileBytes: 16 * 1024 * 1024,
  parse: (value) => CutoverSchema.parse(value),
  unreadable
})

export function quirkydMigrationCutoverJournalDirectory(userDataPath: string): string {
  return journals.directory(userDataPath)
}

/** Every journaled move; throws rather than skipping a file it cannot trust. */
export function listQuirkydMigrationSourceCutovers(
  userDataPath: string
): QuirkydMigrationSourceCutover[] {
  return journals.list(userDataPath)
}

/** The target's moves, oldest first; throws unless they form one chain. */
export function listQuirkydMigrationCutoverChainForTarget(
  userDataPath: string,
  sshTargetId: string
): QuirkydMigrationSourceCutover[] {
  return chainForTarget(listQuirkydMigrationSourceCutovers(userDataPath), sshTargetId)
}

function chainForTarget(
  cutovers: readonly QuirkydMigrationSourceCutover[],
  sshTargetId: string
): QuirkydMigrationSourceCutover[] {
  return orderMigrationJournalChain(
    cutovers.filter((cutover) => cutover.sshTargetId === sshTargetId),
    unreadable,
    `SSH target ${sshTargetId}`
  )
}

/** The server holds what this move carried; the source rows on this desktop are leftovers. */
export function isCommittedQuirkydMigration(cutover: QuirkydMigrationSourceCutover): boolean {
  return cutover.phase === 'destination-committed' || cutover.phase === 'source-retired'
}

/**
 * The host's first move began and never committed, so this desktop still holds the only proven
 * copy of its projects. A later move that stopped short leaves the earlier commit in charge.
 * A move into a server this desktop no longer has can never be finished, so it doesn't count.
 */
export function findUnfinishedQuirkydMigration(
  userDataPath: string,
  sshTargetId: string
): QuirkydMigrationSourceCutover | null {
  const saved = new Set(listEnvironments(userDataPath).map((environment) => environment.id))
  // Why before ordering: a crash-orphaned journal beside a real one would otherwise fork the chain.
  const chain = chainForTarget(
    listQuirkydMigrationSourceCutovers(userDataPath).filter(
      (cutover) =>
        isCommittedQuirkydMigration(cutover) || saved.has(cutover.destinationEnvironmentId)
    ),
    sshTargetId
  )
  return chain.some(isCommittedQuirkydMigration) ? null : (chain.at(-1) ?? null)
}

/** Every journal a host's stopped or never-registered server leaves behind; they grant nothing. */
export function removeQuirkydMigrationJournalsForDestination(
  userDataPath: string,
  sshTargetId: string,
  environmentId: string
): void {
  for (const cutover of listQuirkydMigrationSourceCutovers(userDataPath)) {
    if (cutover.sshTargetId === sshTargetId && cutover.destinationEnvironmentId === environmentId) {
      journals.remove(userDataPath, cutover.migrationId)
    }
  }
}
