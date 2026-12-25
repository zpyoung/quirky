import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DELIVERY_COLUMNS, EVENT_COLUMNS } from './stored-event-row.mjs'

const declare = (columns) =>
  Object.entries(columns)
    .map(
      ([name, type]) =>
        `${name} ${type.replace('nullable ', '')}${type.startsWith('nullable') ? '' : ' not null'}`
    )
    .join(', ')
/** All that a pattern query reads, so that it never opens the rows with their large bodies. */
const STEP_COLUMNS =
  'replayed, run, attempt, node, phase, name, operation, outcome, retry_of, stream, sequence'
const insertInto = (table, columns, verb) =>
  `insert or ${verb} into ${table} values (${Object.keys(columns)
    .map((name) => `:${name}`)
    .join(', ')})`

export const sqliteUnimplemented = {
  engineGrants: 'The file has no roles. The adapter alone keeps projects apart.',
  trajectoryOperator: 'No trajectory operator. The adapter writes patterns as SQL.'
}

export async function openSqliteEngine({ folder, engineMemoryMiB }) {
  const database = new DatabaseSync(join(folder, 'trajectories.sqlite'))
  database.exec(`
    pragma journal_mode = wal;
    pragma synchronous = full;
    pragma secure_delete = on;
    pragma cache_size = -${engineMemoryMiB * 1024};
    create table if not exists events (${declare(EVENT_COLUMNS)}, primary key (position), unique (project, host, id));
    create index if not exists events_by_position on events (project, host, position);
    create index if not exists events_by_step on events (project, host, kind, ${STEP_COLUMNS});
    create index if not exists events_by_session on events (project, host, session, position);
    create index if not exists events_by_run on events (project, host, run, attempt, kind);
    create table if not exists deliveries (${declare(DELIVERY_COLUMNS)}, primary key (project, host, source, epoch, sequence)) without rowid;
    create table if not exists store (epoch text not null);
  `)
  const putEvent = database.prepare(insertInto('events', EVENT_COLUMNS, 'replace'))
  const putDelivery = database.prepare(insertInto('deliveries', DELIVERY_COLUMNS, 'ignore'))
  const deliveryNames = Object.keys(DELIVERY_COLUMNS)

  function inTransaction(work) {
    database.exec('begin immediate')
    try {
      work()
      database.exec('commit')
    } catch (error) {
      database.exec('rollback')
      throw error
    }
  }

  function remove(targets) {
    inTransaction(() => {
      for (const [table, where] of targets) {
        database.exec(`delete from ${table} where ${where}`)
      }
    })
  }

  function reclaim() {
    // secure_delete leaves fragments behind when it repacks a page. A rebuild doesn't.
    database.exec('vacuum')
    database.exec('pragma wal_checkpoint(truncate)')
  }

  return {
    version: database.prepare('select sqlite_version() as version').get().version,
    tables: { events: 'events', deliveries: 'deliveries' },
    query: async (sql) => database.prepare(sql).all(),
    readEpoch: async () => database.prepare('select epoch from store').get()?.epoch,
    async writeEpoch(epoch) {
      database.prepare('insert into store values (?)').run(epoch)
      return epoch
    },
    async write({ events, deliveries }) {
      inTransaction(() => {
        for (const event of events) {
          putEvent.run(event)
        }
        for (const delivery of deliveries) {
          putDelivery.run(Object.fromEntries(deliveryNames.map((name) => [name, delivery[name]])))
        }
      })
    },
    maintain: async () => database.exec('analyze'),
    remove: async (targets) => remove(targets),
    reclaim: async () => reclaim(),
    async erase(targets) {
      remove(targets)
      reclaim()
    },
    async close() {
      database.close()
    }
  }
}
