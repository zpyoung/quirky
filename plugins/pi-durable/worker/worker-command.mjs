import { createInterface } from 'node:readline'
import { createChatFeed } from './chat-feed.mjs'
import { openDurableSession } from './durable-session.mjs'
import { OwnerLeaseHeldError } from './owner-lease.mjs'
import { inspectSession } from './session-inspection.mjs'
import { LIBRARY_VERSION, WORKER_VERSION } from './worker-version.mjs'

const USAGE = 'Usage: pi-durable-worker --version | session <directory> | receipts <directory>'
/** Fast enough to read as an answer, slow enough that a person can press Stop. */
const PRACTICE_MODEL = { tokensPerSecond: 200 }

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

const sessionCommands = (session, feed, exit) => ({
  submit: ({ requestId, text, whenBusy, model }) =>
    session.submit(requestId, text, whenBusy, model),
  'use-models': (update) => session.hostModels.use(update),
  'model-answer': (reply) => session.hostModels.answer(reply),
  resume: async () => {
    session.resume()
    await feed.start()
  },
  stop: ({ stopId }) => session.stop(stopId),
  acknowledge: ({ cursor }) => feed.acknowledge(cursor),
  'settle-edit': async ({ taskId, wasApplied }) => ({
    settled: await session.settleEdit(taskId, wasApplied)
  }),
  close: exit
})

const drillCommands = (session) => {
  const { state, pendingApprovals, approve, deliverCi } = inspectSession(session)
  return {
    lookup: ({ requestId }) => session.lookup(requestId),
    state,
    pendingApprovals,
    approve: ({ taskId, operation, allow }) => approve(taskId, operation, allow),
    deliverCi: ({ status }) => deliverCi(status),
    usage: async () => ({
      cpuMicros: process.cpuUsage(),
      rssBytes: process.memoryUsage.rss(),
      peakRssKb: process.resourceUsage().maxRSS
    })
  }
}

async function answer(commands, { id, type, ...params }) {
  try {
    if (!Object.hasOwn(commands, type)) {
      throw new Error(`Unknown command: ${type}`)
    }
    const data = (await commands[type](params)) ?? null
    send({ type: 'response', id, command: type, success: true, data })
  } catch (error) {
    const reason = `${error.name}: ${error.message}`
    send({ type: 'response', id, command: type, success: false, error: reason })
  }
}

async function runSession(directory, options, isDrill) {
  const session = await openDurableSession(directory, {
    model: PRACTICE_MODEL,
    askHost: send,
    ...options
  })
  const feed = createChatFeed(session, send)
  const exit = async () => {
    feed.stop()
    await session.close()
    setImmediate(() => process.exit(0))
  }
  const commands = {
    ...sessionCommands(session, feed, exit),
    ...(isDrill ? drillCommands(session) : {})
  }
  const appliedStop = await session.applySavedStop()
  send({ type: 'ready', worker: WORKER_VERSION, library: LIBRARY_VERSION, appliedStop })
  for await (const line of createInterface({ input: process.stdin })) {
    // Not awaited: a stop has to arrive while an earlier request is still running.
    void answer(commands, JSON.parse(line))
  }
  // Its host is gone. Whatever still runs is saved, and the next worker goes on with it.
  await exit()
}

/** Reads what this session was sent and saved, and starts none of its work. */
async function printReceipts(directory, options) {
  const session = await openDurableSession(directory, options)
  send({ type: 'receipts', receipts: await session.receipts() })
  await session.close()
}

/** `guarded` belongs to the entry point, so no argument can turn the guards off. */
export async function runWorkerCommand([command, directory, ...rest], { guarded }) {
  if (command === '--version') {
    console.log(`Pi Durable worker ${WORKER_VERSION} (library ${LIBRARY_VERSION})`)
    return
  }
  const drill = rest[0] === '--drill' ? { recordsCalls: true, ...JSON.parse(rest[1]) } : null
  if (!directory || !['session', 'receipts'].includes(command) || (rest.length > 0 && !drill)) {
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  try {
    const options = { model: drill?.model, ...drill, guarded }
    await (command === 'receipts'
      ? printReceipts(directory, options)
      : runSession(directory, drill ? options : { guarded }, drill !== null))
  } catch (error) {
    send({
      type: error instanceof OwnerLeaseHeldError ? 'refused' : 'failed',
      error: { name: error.name, message: error.message }
    })
    process.exitCode = 1
  }
}
