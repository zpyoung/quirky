import { randomBytes } from 'node:crypto'
import { literal } from './pattern-query.mjs'
import { DELIVERY_COLUMNS, EVENT_COLUMNS } from './stored-event-row.mjs'
import { probeTrajectoryOperator } from './trajectdb-operator-probe.mjs'
import { startTrajectdb } from './trajectdb-service.mjs'

const declare = (columns) =>
  Object.entries(columns)
    .map(([name, type]) => {
      const base = type.endsWith('integer') ? 'UInt64' : 'String'
      return `${name} ${type.startsWith('nullable') ? `Nullable(${base})` : base}`
    })
    .join(', ')

const lines = (columns, rows) =>
  rows
    .map((row) =>
      JSON.stringify(Object.fromEntries(Object.keys(columns).map((name) => [name, row[name]])))
    )
    .join('\n')

/** Contract rows in custom tables: the built-in span table has no revision, source or sequence. */
export async function openTrajectdbEngine(options) {
  const service = await startTrajectdb(options)
  const { query } = service
  try {
    for (const statement of [
      `create table if not exists events (${declare(EVENT_COLUMNS)}, index by_session session type bloom_filter granularity 1, index by_run run type bloom_filter granularity 1) engine = ReplacingMergeTree(revision) order by (project, host, id)`,
      `create table if not exists deliveries (${declare(DELIVERY_COLUMNS)}) engine = ReplacingMergeTree() order by (project, host, source, epoch, sequence)`,
      'create table if not exists store (epoch String) engine = MergeTree() order by epoch'
    ]) {
      await query(statement)
    }
  } catch (error) {
    await service.stop()
    throw error
  }

  const insert = (table, columns, rows) =>
    rows.length === 0
      ? undefined
      : service.request(
          `/?query=${encodeURIComponent(`INSERT INTO ${table} FORMAT JSONEachRow`)}`,
          lines(columns, rows)
        )

  async function createReader({ project, host }) {
    const role = `reader_${randomBytes(6).toString('hex')}`
    const key = randomBytes(24).toString('hex')
    await query(`create role ${role} api_key '${key}'`)
    for (const table of ['events', 'deliveries']) {
      await query(`grant select on ${table} to ${role}`)
      // The service combines a role's policies with AND, and takes one column in each.
      for (const [column, value] of Object.entries({ project, host })) {
        await query(
          `create policy ${role}_${table}_${column} on ${table} for ${role} using (${column} = ${literal(value)})`
        )
      }
    }
    return key
  }

  async function remove(targets) {
    for (const [table, where] of targets) {
      await query(`delete from ${table} where ${where}`)
    }
  }

  async function maintain() {
    for (const table of ['events', 'deliveries']) {
      await query(`optimize table ${table} final`)
    }
  }

  async function reclaim() {
    await maintain()
    await query('vacuum')
  }

  return {
    version: (await query('select version() as version'))[0].version,
    service: { port: service.port, processId: service.processId },
    tables: { events: 'events final', deliveries: 'deliveries final' },
    query: (sql) => query(sql),
    queryAs(grant) {
      let key
      return async (sql) => {
        key ??= createReader(grant)
        return query(sql, await key)
      }
    },
    readEpoch: async () => (await query('select epoch from store'))[0]?.epoch,
    async writeEpoch(epoch) {
      await query(`insert into store (epoch) values ('${epoch}')`)
      return epoch
    },
    // Two requests, so a crash between them loses a delivery count and never an event.
    async write({ events, deliveries }) {
      await insert('events', EVENT_COLUMNS, events)
      await insert('deliveries', DELIVERY_COLUMNS, deliveries)
    },
    maintain,
    remove,
    reclaim,
    async erase(targets) {
      await remove(targets)
      await reclaim()
    },
    probeTrajectoryOperator: () => probeTrajectoryOperator(service),
    close: () => service.stop()
  }
}
