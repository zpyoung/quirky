import { UnsupportedQueryError } from './workload-problems.mjs'

/**
 * Ways to break a store so that the comparison has to fail. `reports` is the class it must report. `at`
 * names the only workload that can see the fault.
 */
export const FAULTS = {
  /** Calls the next success of the same tool a retry, whatever its arguments were. */
  wrongMatch: {
    reports: 'wrongMatch',
    breaks: (engine) => ({
      query: (sql) =>
        engine.query(
          sql
            .replaceAll(
              'b.retry_of = a.node',
              'b.start_stream = a.end_stream and b.start_at > a.end_at'
            )
            .replaceAll(/ and s\.operation = '[^']+'/g, '')
        )
    })
  },
  /** Finds nothing in the first search during a write, and is right ever after. */
  wrongMatchDuringWrites: {
    reports: 'wrongMatch',
    at: 'liveWrites',
    breaks(engine) {
      let isWriting = false
      return {
        async maintain() {
          await engine.maintain()
          isWriting = true
        },
        async query(sql) {
          if (isWriting && sql.startsWith('with steps as')) {
            isWriting = false
            return []
          }
          return engine.query(sql)
        }
      }
    }
  },
  /** Holds every event, but gives a failed call back as a successful one. */
  damagedEvent: {
    reports: 'wrongMatch',
    at: 'history',
    breaks: (engine) => ({
      async query(sql) {
        const rows = await engine.query(sql)
        return sql.includes('and position > ')
          ? rows.map((row) => ({
              ...row,
              body: row.body.replace('"outcome":"failure"', '"outcome":"success"')
            }))
          : rows
      }
    })
  },
  lostEvent: {
    reports: 'lostEvent',
    breaks: (engine) => ({
      write: ({ events, deliveries }) => engine.write({ events: events.slice(1), deliveries })
    })
  },
  crossProjectLeak: {
    reports: 'crossProjectLeak',
    breaks: (engine) => ({
      query: (sql) => engine.query(sql.replaceAll(/project = '[^']+' and host = '[^']+'/g, '1 = 1'))
    })
  },
  unreportedUnsupported: {
    reports: 'unreportedUnsupported',
    breaks: (engine) => ({
      async query(sql) {
        if (sql.includes('without_cost')) {
          throw new UnsupportedQueryError('no sums')
        }
        return engine.query(sql)
      }
    })
  }
}

export const withFault = (engine, fault) =>
  fault ? { ...engine, ...FAULTS[fault].breaks(engine) } : engine
