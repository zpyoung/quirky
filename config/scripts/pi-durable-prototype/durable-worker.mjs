import { createInterface } from 'node:readline'
import { openDurableSession, RequestConflictError } from './durable-session.mjs'
import { OwnerLeaseHeldError } from './owner-lease.mjs'

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const { directory, ...options } = JSON.parse(process.argv[2])

const operations = (session) => ({
  submit: ({ requestId, text, whenBusy }) => session.submit(requestId, text, whenBusy),
  lookup: ({ requestId }) => session.lookup(requestId),
  state: () => session.state(),
  stop: () => session.stop(),
  resume: async () => session.resume(),
  pendingApprovals: () => session.pendingApprovals(),
  approve: ({ taskId, operation, allow }) => session.approve(taskId, operation, allow),
  deliverCi: ({ status }) => session.deliverCi(status),
  usage: async () => ({
    cpuMicros: process.cpuUsage(),
    rssBytes: process.memoryUsage.rss(),
    peakRssKb: process.resourceUsage().maxRSS
  }),
  close: async () => {
    await session.close()
    setImmediate(() => process.exit(0))
  }
})

try {
  const session = await openDurableSession(directory, options)
  const handlers = operations(session)
  send({ event: 'ready', wake: session.harness.wake() })
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, op, ...params } = JSON.parse(line)
    // Not awaited: a stop has to arrive while an earlier request is still running.
    handlers[op](params).then(
      (result) => send({ id, result: result ?? null }),
      (error) =>
        send({ id, error: { name: error.name, conflict: error instanceof RequestConflictError } })
    )
  }
} catch (error) {
  send({
    event: error instanceof OwnerLeaseHeldError ? 'refused' : 'failed',
    error: { name: error.name, message: error.message }
  })
  process.exitCode = 1
}
