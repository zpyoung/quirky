#!/usr/bin/env node
const { appendFileSync, watchFile, unwatchFile, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { createInterface } = require('node:readline')

const args = process.argv.slice(3)
if (args.includes('--version')) {
  console.log('codex-cli 0.150.0')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('Usage: codex [OPTIONS] [COMMAND]')
  process.exit(0)
}

const directory = process.argv[2]
const threadId = 'relay-thread'
const turnId = 'relay-turn'
const itemId = 'relay-answer'
let status = null
let text = ''
const record = (event) =>
  appendFileSync(
    join(directory, 'provider.jsonl'),
    `${JSON.stringify({ event, pid: process.pid })}\n`
  )
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const notify = (method, params) => send({ method, params: { threadId, ...params } })
const item = () => ({ type: 'agentMessage', id: itemId, text })
const turn = () => ({ id: turnId, status, items: [item()] })
const delta = (value) => {
  text += value
  notify('item/agentMessage/delta', { itemId, turnId, delta: value })
}
function waitForGate(name, proceed) {
  const path = join(directory, name)
  watchFile(path, { interval: 25 }, (stat) => {
    if (!stat.size) {
      return
    }
    unwatchFile(path)
    proceed()
  })
}
record('spawn')
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const request = JSON.parse(line)
  if (request.id === undefined) {
    return
  }
  const reply = (result) => send({ id: request.id, result })
  switch (request.method) {
    case 'initialize':
      record('initialize')
      reply({ userAgent: 'codex-relay-stub' })
      break
    case 'thread/start':
    case 'thread/resume':
      record(request.method)
      reply({ thread: { id: threadId, turns: status ? [turn()] : [] }, model: 'gpt-5.5' })
      break
    case 'thread/read':
      record('thread-read')
      reply({ thread: { id: threadId, turns: status ? [turn()] : [] } })
      break
    case 'model/list':
    case 'skills/list':
      reply({ data: [] })
      break
    case 'turn/start':
      record('turn-start')
      status = 'inProgress'
      reply({ turn: turn() })
      notify('turn/started', { turn: turn() })
      notify('item/started', { turnId, item: item() })
      delta('Before restart. ')
      waitForGate('continue', () => {
        delta('Produced while closed.')
        record('continued')
        waitForGate('finish', () => {
          status = 'completed'
          notify('item/completed', { turnId, item: item() })
          notify('turn/completed', { turn: turn() })
        })
        writeFileSync(join(directory, 'continued'), String(process.pid))
      })
      break
    default:
      reply({})
  }
})
input.on('close', () => process.exit(0))
