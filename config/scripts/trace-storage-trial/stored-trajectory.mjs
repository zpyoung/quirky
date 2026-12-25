import { randomUUID } from 'node:crypto'
import {
  projectTrajectory,
  readTrajectoryEvent,
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES
} from '../../../src/packages/plugin-sdk/trajectory.js'
import {
  eventPosition,
  receipt,
  settleDelivery
} from '../../../src/packages/plugin-sdk/trajectory-delivery.js'
import { diffSteps } from './attempt-step-diff.mjs'
import { inScope, literal, matchesFromRows, patternQuery } from './pattern-query.mjs'
import { eventRow } from './stored-event-row.mjs'
import { costQuery, costsFromRows, stepRowsQuery, stepsFromRows } from './workload-queries.mjs'
import { sortMatches } from './trajectory-pattern-matcher.mjs'

const keyOf = ({ project, host }, id) => JSON.stringify([project, host, id])

/**
 * The contract's consumer over one engine. Receipts and query texts are shared, so the engines
 * differ only in what they store and how they run it.
 */
export async function openStoredTrajectory(engine) {
  const { events, deliveries } = engine.tables
  const [{ head }] = await engine.query(`select coalesce(max(position), 0) as head from ${events}`)
  const epoch = (await engine.readEpoch()) ?? (await engine.writeEpoch(randomUUID()))
  const counts = { skipped: 0, rejected: 0, conflicts: 0, dropped: 0 }
  let position = Number(head)

  async function heldEvents(reads) {
    const scopes = new Map()
    for (const read of reads) {
      if (read.status === 'read') {
        const { scope, id } = read.event
        const key = keyOf(scope, '')
        const wanted = scopes.get(key) ?? { scope, ids: new Set() }
        scopes.set(key, { scope, ids: wanted.ids.add(id) })
      }
    }
    const held = new Map()
    for (const { scope, ids } of scopes.values()) {
      const rows = await engine.query(
        `select id, body from ${events} where ${inScope(scope)} and id in (${[...ids].map(literal).join(', ')})`
      )
      for (const row of rows) {
        held.set(keyOf(scope, row.id), JSON.parse(row.body))
      }
    }
    return held
  }

  function classify(read, held, staged, sequences) {
    if (read.status === 'rejected') {
      counts.rejected += 1
      return receipt('rejected', null, read.reason)
    }
    if (read.status === 'skipped') {
      counts.skipped += 1
      if (read.position) {
        sequences.push(read.position)
      }
      return receipt('skipped', read.position?.id ?? null, read.reason)
    }
    const { event } = read
    const key = keyOf(event.scope, event.id)
    sequences.push(eventPosition(event))
    const settled = settleDelivery(held.get(key) ?? null, event)
    if (settled.status === 'accepted' || settled.status === 'revised') {
      position += 1
      held.set(key, event)
      staged.set(key, eventRow(event, position))
    } else if (settled.reason === 'revision_conflict') {
      counts.conflicts += 1
    }
    return settled
  }

  function reader(grant) {
    return {
      async read({ run = null, cursor = null, limit = TRAJECTORY_BATCH_LIMIT, ...scope }) {
        if (scope.project !== grant.project || scope.host !== grant.host) {
          throw new Error('Not granted')
        }
        const from = cursor === null ? 0 : Number(cursor.split('.')[1])
        if (cursor !== null && !cursor.startsWith(`${epoch}.`)) {
          return { status: 'reset', reason: 'unknown_cursor' }
        }
        const rows = await engine.query(
          `select position, body from ${events} where ${inScope(scope)} and position > ${from}${
            run === null ? '' : ` and run = ${literal(run)}`
          } order by position limit ${limit + 1}`
        )
        const page = rows.slice(0, limit)
        const more = rows.length > limit
        const last = more ? Number(page.at(-1).position) : position
        return {
          status: 'page',
          events: page.map(({ body }) => JSON.parse(body)),
          cursor: `${epoch}.${last}`,
          more
        }
      },
      async match(pattern) {
        const rows = await engine.query(patternQuery(grant, pattern, engine.tables))
        return sortMatches(matchesFromRows(pattern, rows))
      },
      /** Everything one session holds, and the graph that shows what happened in it. */
      async session(session) {
        const rows = await engine.query(
          `select position, body from ${events} where ${inScope(grant)} and session = ${literal(session)} order by position`
        )
        const held = rows.map(({ body }) => JSON.parse(body))
        return { events: held, graph: projectTrajectory(held) }
      },
      /** What two attempts did alike and differently. */
      async diff(first, second) {
        const [before, after] = await Promise.all(
          [first, second].map(async (attempt) =>
            stepsFromRows(await engine.query(stepRowsQuery(grant, attempt, engine.tables)))
          )
        )
        return diffSteps(before, after)
      },
      async costs() {
        return costsFromRows(await engine.query(costQuery(grant, engine.tables)))
      }
    }
  }

  return {
    capabilities: { ...TRAJECTORY_CAPABILITIES },
    async accept(batch) {
      const reads = batch.slice(0, TRAJECTORY_BATCH_LIMIT).map(readTrajectoryEvent)
      const held = await heldEvents(reads)
      const staged = new Map()
      const sequences = []
      const receipts = batch.map((_, index) =>
        index < TRAJECTORY_BATCH_LIMIT
          ? classify(reads[index], held, staged, sequences)
          : receipt('dropped', null, 'batch_limit')
      )
      const numbered = sequences.filter(({ sequence }) => typeof sequence === 'number')
      await engine.write({ events: [...staged.values()], deliveries: numbered })
      return receipts
    },
    async coverage() {
      const [{ held }] = await engine.query(`select count(*) as held from ${events}`)
      const holes = await engine.query(`with spaced as (
  select project, host, source, epoch, sequence,
    lag(sequence) over (partition by project, host, source, epoch order by sequence) as previous
  from ${deliveries}
)
select project, host, source, epoch, sequence, coalesce(previous, 0) as previous
from spaced where sequence > coalesce(previous, 0) + 1`)
      return {
        held: Number(held),
        ...counts,
        untracked: 0,
        missing: holes.map(({ previous, sequence, project, host, source, epoch: stream }) => ({
          project,
          host,
          source,
          epoch: stream,
          from: Number(previous) + 1,
          to: Number(sequence) - 1
        }))
      }
    },
    reader,
    /** Without a run, everything the scope holds. Sequences of an erased run stay accounted for. */
    async erase({ run = null, ...scope }) {
      await engine.erase(
        run === null
          ? [
              ['events', inScope(scope)],
              ['deliveries', inScope(scope)]
            ]
          : [['events', `${inScope(scope)} and run = ${literal(run)}`]]
      )
    },
    /** The retention limit: only the newest events of a scope stay. It gives no disk space back. */
    async keepNewest(scope, count) {
      const [oldestKept] = await engine.query(
        `select position from ${events} where ${inScope(scope)} order by position desc limit 1 offset ${count - 1}`
      )
      await engine.remove([
        ['events', `${inScope(scope)} and position < ${Number(oldestKept.position)}`]
      ])
    },
    close: () => engine.close()
  }
}
