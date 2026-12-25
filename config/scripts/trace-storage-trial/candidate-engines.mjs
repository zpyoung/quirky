import { duckdbUnimplemented, openDuckdbEngine } from './duckdb-engine.mjs'
import { openSqliteEngine, sqliteUnimplemented } from './sqlite-engine.mjs'
import { openTrajectdbEngine } from './trajectdb-engine.mjs'

export const CANDIDATES = {
  sqlite: { open: openSqliteEngine, unimplemented: sqliteUnimplemented, download: false },
  duckdb: { open: openDuckdbEngine, unimplemented: duckdbUnimplemented, download: true },
  trajectdb: { open: openTrajectdbEngine, unimplemented: {}, download: true }
}

/** The control arm is SQLite again, so the difference between the two is the noise. */
export const candidateOf = (arm) => arm.replace(/-control$/, '')
