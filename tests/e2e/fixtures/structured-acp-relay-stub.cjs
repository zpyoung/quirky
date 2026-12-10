#!/usr/bin/env node
const { appendFileSync, watchFile, unwatchFile } = require('node:fs')
const { join } = require('node:path')
const { createInterface } = require('node:readline')

const [directory, ...args] = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('grok 1.0.46')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('Usage: grok agent [OPTIONS] stdio')
  process.exit(0)
}
if (args[0] !== 'agent' || args.at(-1) !== 'stdio') {
  throw new Error(`Expected grok agent stdio, got: ${args.join(' ')}`)
}

const sessionId = 'relay-grok-session'
const permissionId = 0
const toolCallId = 'relay-edit'
const modelState = {
  currentModelId: 'grok-4.7',
  availableModels: [{ modelId: 'grok-4.7', name: 'Grok 4.7' }]
}
const eventsPath = join(directory, 'provider-events.log')
const record = (event) => appendFileSync(eventsPath, `${process.pid} ${event}\n`)
const diagnostic = (event) =>
  appendFileSync(join(directory, 'provider-wire.log'), `${process.pid} ${event}\n`)
const send = (frame, written) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`, written)
const notify = (update, meta, written) =>
  send({ method: 'session/update', params: { sessionId, update, _meta: meta } }, written)
const chunk = (text, meta, written) =>
  notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, meta, written)

function waitForGate(name, proceed) {
  const path = join(directory, name)
  watchFile(path, { interval: 25 }, (stat) => {
    if (stat.size > 0) {
      unwatchFile(path)
      proceed()
    }
  })
}

let conversation = false
let initializations = 0
process.on('uncaughtExceptionMonitor', (error) => diagnostic(error.message))
function beginConversation() {
  if (!conversation) {
    conversation = true
    // The catalog probes initialize, but never open a conversation.
    for (let count = 0; count < initializations; count += 1) {
      record('initialize')
    }
  }
}

let promptCount = 0
let awaitApproval
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (conversation && method !== undefined) {
    diagnostic(`${String(id)} ${method}`)
  }
  const reply = (value) => send({ id, result: value })
  const unsupported = () => send({ id, error: { code: -32601, message: 'Method not found' } })
  if (method === undefined && conversation && id === permissionId) {
    const option = result?.outcome
    record(`permission-response ${option?.optionId ?? option?.outcome ?? 'error'}`)
    if (option?.outcome === 'selected' && option.optionId === 'allow-once') {
      const approved = awaitApproval
      awaitApproval = undefined
      approved?.()
    }
    return
  }
  switch (method) {
    case 'initialize':
      if (conversation) {
        record('initialize')
      } else {
        initializations += 1
      }
      reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
        _meta: { agentVersion: '1.0.46', modelState }
      })
      break
    case 'session/new':
      beginConversation()
      record(`session/new ${sessionId}`)
      reply({ sessionId, models: modelState })
      break
    case 'session/load':
    case 'session/resume':
      beginConversation()
      record(`${method} ${params.sessionId}`)
      unsupported()
      break
    case 'session/prompt': {
      beginConversation()
      const text = params.prompt.find((block) => block.type === 'text')?.text
      record(`session/prompt ${params.sessionId} ${JSON.stringify(text)}`)
      if (params.sessionId !== sessionId || typeof params._meta?.promptId !== 'string') {
        throw new Error('Expected a prompt for the original Grok session with its prompt identity')
      }
      const meta = { promptId: params._meta.promptId, turnStartMs: Date.now() }
      const finish = () =>
        send({ id, result: { stopReason: 'end_turn' } }, () => record('prompt-result'))
      promptCount += 1
      if (promptCount === 1) {
        chunk('Grok started before restart.', meta)
        waitForGate('continue', () => {
          chunk(' Grok kept writing while closed.', meta, () => record('offline-update'))
          const toolCall = { toolCallId, kind: 'edit', title: 'Write relay test note' }
          notify({ sessionUpdate: 'tool_call', ...toolCall }, meta)
          awaitApproval = () => {
            notify({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' }, meta)
            waitForGate('finish', finish)
          }
          send(
            {
              id: permissionId,
              method: 'session/request_permission',
              params: {
                sessionId,
                toolCall,
                options: [
                  { optionId: 'allow-once', kind: 'allow_once', name: 'Yes' },
                  {
                    optionId: 'reject-once',
                    kind: 'reject_once',
                    name: 'No, and tell Grok what to do differently'
                  }
                ]
              }
            },
            () => record('offline-permission')
          )
        })
      } else if (promptCount === 2) {
        chunk('Grok answered the next message.', meta)
        waitForGate('finish-next', finish)
      } else {
        throw new Error('Unexpected extra prompt')
      }
      break
    }
    case 'session/cancel':
      record('session/cancel')
      break
    default:
      if (id !== undefined) {
        unsupported()
      }
  }
})
input.on('close', () => {
  if (conversation) {
    diagnostic('stdin closed')
  }
  process.exit(0)
})
