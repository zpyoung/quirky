import { randomUUID } from 'node:crypto'

/** Questions to a forked server over its message channel. Each is answered, or fails once the
 *  server has ended; `lastWords` then says what it printed. */
export function serverProcessQuestions(child, lastWords) {
  const waiting = new Map()
  const { promise: ready, resolve: onReady, reject: onDead } = Promise.withResolvers()
  const { promise: end, resolve: onEnd } = Promise.withResolvers()
  child.on('message', ({ id, value, error, ready: isReady }) => {
    if (isReady) {
      onReady()
      return
    }
    const { resolve, reject } = waiting.get(id)
    waiting.delete(id)
    if (error) {
      reject(new Error(error))
    } else {
      resolve(value)
    }
  })
  child.on('exit', (code, signal) => {
    const gone = new Error(`the server ended: ${code ?? signal}\n${lastWords()}`)
    onDead(gone)
    waiting.forEach(({ reject }) => reject(gone))
    onEnd({ how: signal ?? code, gone })
  })
  return {
    ready,
    /** The signal or code the server ended with. */
    exited: end.then(({ how }) => how),
    ask: (message) =>
      new Promise((resolve, reject) => {
        const id = randomUUID()
        waiting.set(id, { resolve, reject })
        // A killed server's channel closes before its exit is reported.
        child.send({ id, ...message }, (error) => error && end.then(({ gone }) => reject(gone)))
      })
  }
}
