import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export class OwnerLeaseHeldError extends Error {
  constructor() {
    super('Another process owns this durable session')
    this.name = 'OwnerLeaseHeldError'
  }
}

/**
 * The single-owner guard the library leaves to its host. The lock is the operating system's, so it
 * ends with the process, however that ends, and a stopped (not dead) owner still holds it.
 */
export function acquireOwnerLease(directory) {
  const database = new DatabaseSync(join(directory, 'owner-lease.sqlite'), { timeout: 0 })
  try {
    database.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    database.close()
    // 5 is SQLITE_BUSY.
    if (error.errcode === 5) {
      throw new OwnerLeaseHeldError()
    }
    throw error
  }
  return { release: () => database.close() }
}
