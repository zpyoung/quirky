import { duckdbUnimplemented, openDuckdbEngine } from './duckdb-engine.mjs'
import { openSqliteEngine, sqliteUnimplemented } from './sqlite-engine.mjs'
import { openTrajectdbEngine } from './trajectdb-engine.mjs'

export const CANDIDATES = {
  sqlite: { open: openSqliteEngine, unimplemented: sqliteUnimplemented, download: false },
  duckdb: { open: openDuckdbEngine, unimplemented: duckdbUnimplemented, download: true },
  trajectdb: { open: openTrajectdbEngine, unimplemented: {}, download: true }
}
