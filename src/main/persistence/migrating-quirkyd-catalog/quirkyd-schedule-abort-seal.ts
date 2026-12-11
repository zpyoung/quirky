import { closeSync, fsyncSync, mkdirSync, openSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurableSync } from '../../durable-file-write'
import {
  quirkydMigrationStagingKey,
  type QuirkydMigrationRequestIdentity
} from './quirkyd-migration-staged-file'

// Kept outside staging cleanup and profile schemas: an acknowledged abort must survive downgrades.
function scheduleAbortSealPath(
  blobRoot: string,
  identity: QuirkydMigrationRequestIdentity
): string {
  return join(dirname(blobRoot), 'quirkyd-schedule-aborts', quirkydMigrationStagingKey(identity))
}

export function assertQuirkydScheduleNotAborted(
  blobRoot: string,
  identity: QuirkydMigrationRequestIdentity
): void {
  if (statSync(scheduleAbortSealPath(blobRoot, identity), { throwIfNoEntry: false })) {
    throw new Error('quirkyd_migration_enabled_schedule_aborted')
  }
}

export function sealQuirkydScheduleAbort(
  blobRoot: string,
  identity: QuirkydMigrationRequestIdentity
): void {
  const path = scheduleAbortSealPath(blobRoot, identity)
  const directory = dirname(path)
  mkdirSync(directory, { mode: 0o700, recursive: true })
  if (!statSync(path, { throwIfNoEntry: false })) {
    writeFileDurableSync(durableWriteTempPath(path), path, '', 0o600)
  }
  // A failed directory sync withholds the proof the source needs to re-enable.
  for (const parent of [directory, dirname(directory)]) {
    const fd = openSync(parent, 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }
}
