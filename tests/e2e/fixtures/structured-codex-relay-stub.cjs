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
const approvalFixture = args.includes('--approval-fixture')
const threadId = approvalFixture ? `fixture-thread-${process.pid}` : 'relay-thread'
let turnId = 'relay-turn'
let turnNumber = 0
let itemId = 'relay-answer'
let status = null
let text = ''
const record = (event, fields = {}) =>
  appendFileSync(
    join(directory, 'provider.jsonl'),
    `${JSON.stringify({ event, pid: process.pid, ...fields })}\n`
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

const approval = (id, itemId, command) =>
  send({
    id,
    method: 'item/commandExecution/requestApproval',
    params: {
      threadId,
      turnId,
      itemId,
      command,
      availableDecisions: ['accept', 'acceptForSession', 'decline']
    }
  })
const resolved = (requestId, owner = threadId) =>
  notify('serverRequest/resolved', { threadId: owner, requestId })
function finishTurn() {
  status = 'completed'
  notify('item/completed', { turnId, item: item() })
  notify('turn/completed', { turn: turn() })
}
function exerciseApprovals() {
  approval(401, 'fixture-allow', 'printf fixture-allow')
  waitForGate('replace', () => {
    approval('replace-old', 'fixture-replace', 'printf fixture-old')
    waitForGate('replace-callback', () => {
      approval('replace-new', 'fixture-replace', 'printf fixture-reject')
      resolved('replace-old')
      resolved('replace-new', `${threadId}-other`)
      delta(' Replacement notifications sent.')
      waitForGate('withdraw', () => {
        approval(403, 'fixture-withdraw', 'printf fixture-withdraw')
        waitForGate('withdraw-callback', () => {
          resolved(403)
          delta(' Withdrawal notification sent.')
          waitForGate('finish-approvals', () => {
            finishTurn()
            record('worker-turn-ended')
          })
        })
      })
    })
  })
}

record('spawn')
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const request = JSON.parse(line)
  if (request.id === undefined) {
    return
  }
  if (approvalFixture && request.method === undefined) {
    record('approval-reply', { frame: request })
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
      if (approvalFixture) {
        turnId = `fixture-turn-${++turnNumber}`
        itemId = `fixture-answer-${turnNumber}`
        text = ''
      }
      status = 'inProgress'
      reply({ turn: turn() })
      notify('turn/started', { turn: turn() })
      if (approvalFixture) {
        notify('item/completed', {
          turnId,
          item: {
            type: 'userMessage',
            id: `fixture-input-${turnNumber}`,
            clientId: request.params.clientUserMessageId,
            content: request.params.input
          }
        })
      }
      notify('item/started', { turnId, item: item() })
      if (approvalFixture) {
        const prompt = request.params.input.find(({ type }) => type === 'text')?.text
        if (prompt === 'Request inert approvals') {
          record('worker-turn-start')
          exerciseApprovals()
        } else if (prompt?.includes('Check the previous consumer generation.')) {
          record('managed-turn-start')
          waitForGate('managed-approval', () => {
            approval(404, 'fixture-managed', 'printf fixture-managed')
            waitForGate('finish-managed', finishTurn)
          })
        } else {
          delta(
            prompt === 'Start the unrelated coordinator'
              ? 'Unrelated coordinator ready.'
              : 'Inert coordinator ready.'
          )
          finishTurn()
        }
        break
      }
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
