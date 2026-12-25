import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { openSqliteEngine } from './sqlite-engine.mjs'
import { checkConformance } from './store-conformance.mjs'
import { createTrialCorpus } from './trial-corpus.mjs'
import { referenceFor } from './trial-expectations.mjs'

// One run of each motif in each scope.
const { deliveries } = createTrialCorpus({ runsPerScope: 14 })
const folders = []
let reference

beforeAll(async () => {
  reference = await referenceFor(deliveries)
})
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

async function failedGates(breakEngine = () => ({})) {
  const root = mkdtempSync(join(tmpdir(), 'trace-store-conformance-'))
  folders.push(root)
  const folderOf = (name) => join(root, name.replaceAll(/[^a-z0-9-]/gi, '_'))
  const { gates } = await checkConformance({
    async openEngine(name) {
      mkdirSync(folderOf(name), { recursive: true })
      const engine = await openSqliteEngine({ folder: folderOf(name), engineMemoryMiB: 16 })
      return { ...engine, ...breakEngine(engine, folderOf(name)) }
    },
    folderOf,
    deliveries,
    reference
  })
  return Object.keys(gates).filter((name) => !gates[name].passed)
}

it('passes SQLite on every gate', async () => {
  expect(await failedGates()).toEqual([])
})

it('rejects a store that loses an acknowledged event', async () => {
  const failed = await failedGates((engine) => ({
    write: ({ events, deliveries: positions }) =>
      engine.write({ events: events.slice(1), deliveries: positions })
  }))
  expect(failed).toEqual(expect.arrayContaining(['history', 'coverage']))
})

it('rejects a store that answers with the same tool called with other arguments', async () => {
  const failed = await failedGates((engine) => ({
    query: (sql) => engine.query(sql.replaceAll(/ and s\.operation = '[^']+'/g, ''))
  }))
  expect(failed).toEqual(expect.arrayContaining(['matches']))
  expect(failed).not.toContain('history')
})

it('rejects a store that answers with another project of the same host', async () => {
  const failed = await failedGates((engine) => ({
    query: (sql) => engine.query(sql.replaceAll(/project = '[^']+' and /g, ''))
  }))
  expect(failed).toEqual(expect.arrayContaining(['grants']))
})

it('rejects a store that reports an erase it did not do', async () => {
  const failed = await failedGates(() => ({ erase: async () => {} }))
  expect(failed).toEqual(['erase', 'erasedText'])
})

it('rejects a store that hides erased rows but keeps their text', async () => {
  const failed = await failedGates((engine) => ({
    async write(rows) {
      await engine.query('create table if not exists journal (body text)')
      await engine.query(`insert into journal values ('${JSON.stringify(rows)}')`)
      await engine.write(rows)
    }
  }))
  expect(failed).toEqual(['erasedText'])
})

const logQueries = (keptAfterErase) => (engine, folder) => {
  const log = join(folder, 'queries.log')
  return {
    query(sql) {
      appendFileSync(log, `${sql}\n`)
      return engine.query(sql)
    },
    async erase(targets) {
      await engine.erase(targets)
      if (!keptAfterErase) {
        writeFileSync(log, '')
      }
    }
  }
}

it('rejects a query log that an erase leaves as it is', async () => {
  expect(await failedGates(logQueries(true))).toEqual(['erasedText'])
})

it('accepts a query log that every erase empties', async () => {
  expect(await failedGates(logQueries(false))).toEqual([])
})

it('rejects a store that keeps answering from memory after an erase', async () => {
  const failed = await failedGates((engine) => {
    const answers = new Map()
    return {
      async query(sql) {
        if (!answers.has(sql)) {
          answers.set(sql, await engine.query(sql))
        }
        return answers.get(sql)
      },
      async write(rows) {
        answers.clear()
        await engine.write(rows)
      }
    }
  })
  expect(failed).toEqual(['erase'])
})
