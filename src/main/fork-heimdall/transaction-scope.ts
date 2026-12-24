import type Database from '../sqlite/sync-database'

// Commit hooks of nested writes, held until the transaction that owns them commits.
const commitHooks = new WeakMap<Database.Database, (() => void)[]>()

/**
 * Runs `operation` inside a BEGIN IMMEDIATE transaction, committing its return value or rolling
 * back whatever it wrote if it throws. Not reentrant: the caller must not already be inside a
 * transaction on this connection.
 */
export function withImmediateTransaction<T>(connection: Database.Database, operation: () => T): T {
  connection.exec('BEGIN IMMEDIATE')
  const hooks: (() => void)[] = []
  commitHooks.set(connection, hooks)
  let result: T
  try {
    result = operation()
    connection.exec('COMMIT')
  } catch (error) {
    if (connection.isTransaction) {
      connection.exec('ROLLBACK')
    }
    throw error
  } finally {
    commitHooks.delete(connection)
  }
  for (const hook of hooks) {
    hook()
  }
  return result
}

/**
 * Same contract as withImmediateTransaction, but nests: a call made while the connection is
 * already inside a transaction passes through without its own BEGIN/COMMIT/ROLLBACK, and its
 * onCommit waits for the outer commit.
 */
export function withReentrantImmediateTransaction<T>(
  connection: Database.Database,
  operation: () => T,
  onCommit?: () => void
): T {
  const run = (): T => {
    const result = operation()
    if (onCommit) {
      commitHooks.get(connection)?.push(onCommit)
    }
    return result
  }
  return connection.isTransaction ? run() : withImmediateTransaction(connection, run)
}
