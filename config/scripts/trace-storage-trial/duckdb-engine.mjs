import { renameSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { candidateEntry } from './install-candidates.mjs'
import { DELIVERY_COLUMNS, EVENT_COLUMNS } from './stored-event-row.mjs'

const declare = (columns) =>
  Object.entries(columns)
    .map(
      ([name, type]) =>
        `${name} ${type.endsWith('integer') ? 'bigint' : 'varchar'}${type.startsWith('nullable') ? '' : ' not null'}`
    )
    .join(', ')

function appendRow(appender, columns, row) {
  for (const [name, type] of Object.entries(columns)) {
    if (row[name] === null) {
      appender.appendNull()
    } else if (type.endsWith('integer')) {
      appender.appendBigInt(BigInt(row[name]))
    } else {
      appender.appendVarchar(row[name])
    }
  }
  appender.endRow()
}

export const duckdbUnimplemented = {
  engineGrants: 'The file has no roles. The adapter alone keeps projects apart.',
  trajectoryOperator: 'No trajectory operator. The adapter writes patterns as SQL.'
}

export async function openDuckdbEngine({ folder, candidatesFolder, engineMemoryMiB, cpus }) {
  const { DuckDBInstance } = await import(
    pathToFileURL(candidateEntry('duckdb', candidatesFolder)).href
  )
  const file = join(folder, 'trajectories.duckdb')
  const limits = {
    memory_limit: `${engineMemoryMiB}MiB`,
    threads: String(cpus),
    autoinstall_known_extensions: 'false',
    autoload_known_extensions: 'false'
  }
  let instance
  let connection
  const query = async (sql) => (await connection.runAndReadAll(sql)).getRowObjectsJS()

  async function open() {
    instance = await DuckDBInstance.create(file, { ...limits, enable_external_access: 'false' })
    connection = await instance.connect()
    for (const statement of [
      `create table if not exists events (${declare(EVENT_COLUMNS)}, primary key (project, host, id))`,
      `create table if not exists deliveries (${declare(DELIVERY_COLUMNS)}, primary key (project, host, source, epoch, sequence))`,
      'create table if not exists store (epoch varchar not null)',
      `create temp table staged_events (${declare(EVENT_COLUMNS)})`,
      `create temp table staged_deliveries (${declare(DELIVERY_COLUMNS)})`
    ]) {
      await connection.run(statement)
    }
  }

  async function close() {
    connection.closeSync()
    instance.closeSync()
  }

  /** The documented way to compact: a checkpoint keeps erased values in column statistics. */
  async function rebuild() {
    await close()
    const copier = await DuckDBInstance.create(':memory:', limits)
    const copying = await copier.connect()
    await copying.run(`attach '${file}' as old_store (read_only)`)
    await copying.run(`attach '${file}.rebuilt' as new_store`)
    await copying.run('copy from database old_store to new_store')
    await copying.run('detach old_store')
    await copying.run('detach new_store')
    copying.closeSync()
    copier.closeSync()
    renameSync(`${file}.rebuilt`, file)
    await open()
  }
  await open()

  async function stage(table, columns, rows) {
    const appender = await connection.createAppender(table, 'main', 'temp')
    for (const row of rows) {
      appendRow(appender, columns, row)
    }
    appender.closeSync()
  }

  async function inTransaction(work) {
    await connection.run('begin transaction')
    try {
      await work()
      await connection.run('commit')
    } catch (error) {
      await connection.run('rollback')
      throw error
    }
  }

  const remove = (targets) =>
    inTransaction(async () => {
      for (const [table, where] of targets) {
        await connection.run(`delete from ${table} where ${where}`)
      }
    })

  async function reclaim() {
    await connection.run('checkpoint')
    await rebuild()
  }

  return {
    version: (await query('select version() as version'))[0].version,
    tables: { events: 'events', deliveries: 'deliveries' },
    query,
    readEpoch: async () => (await query('select epoch from store'))[0]?.epoch,
    async writeEpoch(epoch) {
      await connection.run(`insert into store values ('${epoch}')`)
      return epoch
    },
    write: ({ events, deliveries }) =>
      inTransaction(async () => {
        await stage('staged_events', EVENT_COLUMNS, events)
        await stage('staged_deliveries', DELIVERY_COLUMNS, deliveries)
        await connection.run('insert or replace into events select * from staged_events')
        await connection.run(
          'insert or ignore into deliveries select distinct * from staged_deliveries'
        )
        await connection.run('delete from staged_events')
        await connection.run('delete from staged_deliveries')
      }),
    maintain: () => connection.run('checkpoint'),
    remove,
    reclaim,
    async erase(targets) {
      await remove(targets)
      await reclaim()
    },
    close
  }
}
