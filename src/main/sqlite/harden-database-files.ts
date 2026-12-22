import { chmodSync, existsSync } from 'node:fs'

/** Restrict a SQLite database and its sidecars to the owning user. */
export function hardenSqliteDatabaseFiles(dbPath: (string & {}) | ':memory:'): void {
  if (dbPath === ':memory:') {
    return
  }
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (existsSync(path)) {
        chmodSync(path, 0o600)
      }
    } catch {
      // Why: best-effort — a mount that rejects chmod (SSHFS, some network shares) must not fail DB startup.
    }
  }
}
