import { UnsupportedQueryError } from './workload-problems.mjs'

/** Ways to break a store so that the comparison has to fail, by the class it must report. */
export const FAULTS = {
  /** Calls the next success of the same tool a retry, whatever its arguments were. */
  wrongMatch: (engine) => ({
    query: (sql) =>
      engine.query(
        sql
          .replaceAll(
            'b.retry_of = a.node',
            'b.start_stream = a.end_stream and b.start_at > a.end_at'
          )
          .replaceAll(/ and s\.operation = '[^']+'/g, '')
      )
  }),
  lostEvent: (engine) => ({
    write: ({ events, deliveries }) => engine.write({ events: events.slice(1), deliveries })
  }),
  crossProjectLeak: (engine) => ({
    query: (sql) => engine.query(sql.replaceAll(/project = '[^']+' and host = '[^']+'/g, '1 = 1'))
  }),
  unreportedUnsupported: (engine) => ({
    async query(sql) {
      if (sql.includes('without_cost')) {
        throw new UnsupportedQueryError('no sums')
      }
      return engine.query(sql)
    }
  })
}

export const withFault = (engine, fault) =>
  fault ? { ...engine, ...FAULTS[fault](engine) } : engine
