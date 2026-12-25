import { createInterface } from 'node:readline'
import { openDurableSession } from '../../../plugins/pi-durable/worker/durable-session.mjs'
import { inspectSession } from '../../../plugins/pi-durable/worker/session-inspection.mjs'

const SESSION_ID = 'durable-session-1'
const ALLOW = 'allow'
const { directory, ...options } = JSON.parse(process.argv[2])
const opened = await openDurableSession(directory, {
  ciWaits: true,
  recordsCalls: true,
  ...options
})
const session = { ...opened, ...inspectSession(opened) }

const write = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
const update = (body, meta) =>
  write({
    method: 'session/update',
    params: { sessionId: SESSION_ID, update: body, ...(meta ? { _meta: meta } : {}) }
  })
const textChunk = (sessionUpdate, text) => ({ sessionUpdate, content: { type: 'text', text } })

const outgoing = new Map()
let nextRequestId = 1
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = `bridge-${nextRequestId++}`
    outgoing.set(id, resolve)
    write({ id, method, params })
  })

const openPrompts = new Map()
const reported = { answers: 0, tools: new Map(), approvals: new Set() }

/** A permission question is asked once per process; a `cancelled` answer leaves the edit parked. */
async function askApproval({ taskId, operation }) {
  if (reported.approvals.has(taskId)) {
    return
  }
  reported.approvals.add(taskId)
  const { outcome } = await ask('session/request_permission', {
    sessionId: SESSION_ID,
    toolCall: { toolCallId: String(taskId), title: `Edit ${operation}`, kind: 'edit' },
    options: [
      { optionId: ALLOW, name: 'Allow', kind: 'allow_once' },
      { optionId: 'refuse', name: 'Refuse', kind: 'reject_once' }
    ]
  })
  if (outcome.outcome === 'selected') {
    await session.approve(taskId, operation, outcome.optionId === ALLOW)
  }
}

function reportTools(state) {
  const seen = [
    ...state.live
      .filter((task) => task.tool)
      .map(({ taskId, tool }) => ({ taskId, tool, status: 'in_progress' })),
    ...state.toolResults.map(({ taskId, tool, isError }) => ({
      taskId,
      tool,
      status: isError ? 'failed' : 'completed'
    }))
  ]
  for (const { taskId, tool, status } of seen) {
    const before = reported.tools.get(taskId)
    if (before === status) {
      continue
    }
    reported.tools.set(taskId, status)
    update({
      sessionUpdate: before ? 'tool_call_update' : 'tool_call',
      toolCallId: String(taskId),
      title: tool,
      kind: tool === 'apply_edit' ? 'edit' : 'other',
      status
    })
  }
}

async function settlePrompts() {
  for (const [id, requestId] of openPrompts) {
    const { status, reason } = await session.lookup(requestId)
    if (status === 'done') {
      openPrompts.delete(id)
      write({ id, result: { stopReason: 'end_turn' } })
    } else if (status === 'unanswered') {
      openPrompts.delete(id)
      write(
        reason === 'aborted'
          ? { id, result: { stopReason: 'cancelled' } }
          : { id, error: { code: -32000, message: `The run ended: ${reason}` } }
      )
    }
  }
}

let publishing = false
let publishAgain = false
/** Reads the committed state after each commit and sends what the client has not seen. */
async function publish() {
  publishAgain = true
  if (publishing) {
    return
  }
  publishing = true
  while (publishAgain) {
    publishAgain = false
    const state = await session.state()
    reportTools(state)
    for (const answer of state.answers.slice(reported.answers)) {
      if (answer.text) {
        update(textChunk('agent_message_chunk', answer.text))
      }
    }
    reported.answers = state.answers.length
    for (const approval of await session.pendingApprovals()) {
      void askApproval(approval)
    }
    await settlePrompts()
  }
  publishing = false
}
session.harness.observeCommits({ advance: () => void publish(), end: () => {} })

const handlers = {
  initialize: async () => ({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      _meta: { quirky: { receipt: true, submit: true, state: true, stop: true } }
    }
  }),
  'session/new': async () => ({ sessionId: SESSION_ID }),
  'session/load': async () => {
    const state = await session.state()
    for (const text of state.userTexts) {
      update(textChunk('user_message_chunk', text))
    }
    await publish()
    session.resume()
    return {}
  },
  '_quirky/submit': ({ requestId, text, whenBusy }) => session.submit(requestId, text, whenBusy),
  '_quirky/receipt': ({ requestId }) => session.lookup(requestId),
  '_quirky/state': async () => {
    const { live, unproven, queued, userTexts } = await session.state()
    const saved = userTexts.length + queued.length
    return { live, unproven, queued, saved, approvals: await session.pendingApprovals() }
  },
  '_quirky/pid': () => process.pid,
  '_quirky/approve': ({ taskId, operation, allow }) => session.approve(taskId, operation, allow),
  '_quirky/stop': () => session.stop(),
  '_quirky/ci': ({ status }) => session.deliverCi(status)
}

async function receive(frame) {
  if (frame.method === undefined) {
    outgoing.get(frame.id)?.(frame.result ?? { outcome: { outcome: 'cancelled' } })
    outgoing.delete(frame.id)
    return
  }
  if (frame.method === 'session/cancel') {
    await session.stop()
    return
  }
  if (frame.method === 'session/prompt') {
    const text = frame.params.prompt.map((part) => part.text ?? '').join('')
    // ACP names no message: without a private field the bridge has to invent the identity.
    const requestId = frame.params._meta?.requestId ?? `invented-${crypto.randomUUID()}`
    openPrompts.set(frame.id, requestId)
    await session.submit(requestId, text)
    await publish()
    return
  }
  const handler = handlers[frame.method]
  if (!handler) {
    write({ id: frame.id, error: { code: -32601, message: 'Method not found' } })
    return
  }
  write({ id: frame.id, result: await handler(frame.params ?? {}) })
}

for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line)
  receive(frame).catch((error) => {
    openPrompts.delete(frame.id)
    write({ id: frame.id, error: { code: -32603, message: error.message } })
  })
}
await session.close()
