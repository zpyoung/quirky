#!/usr/bin/env node
// Stand-in for `codex app-server`: an agent that follows the producer guide when asked to, and
// otherwise answers in one line.
const { createInterface } = require('node:readline')
const { openGuideExample, requestedGuideExample } = require('./guide-example-publisher.cjs')

const [directory, ...args] = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('codex-cli 0.150.0')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('Usage: codex [OPTIONS] [COMMAND]')
  process.exit(0)
}

const threadId = 'guide-thread'
const COMMAND_ENV = 'shell_environment_policy.set.'
const turns = []
let commandEnv = process.env
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const notify = (method, params) => send({ method, params: { threadId, ...params } })

/** Codex drops Quirky's variables from a command's environment unless the thread sets them. */
function readCommandEnv({ config = {} }) {
  const inherited = Object.entries(process.env).filter(([key]) => !key.startsWith('QUIRKY_'))
  const set = Object.entries(config)
    .filter(([key]) => key.startsWith(COMMAND_ENV))
    .map(([key, value]) => [key.slice(COMMAND_ENV.length), value])
  commandEnv = Object.fromEntries([...inherited, ...set])
}

async function runTurn(turn, prompt) {
  const example = requestedGuideExample(prompt)
  const text = example
    ? await openGuideExample(example, directory, commandEnv)
    : 'Codex read your message.'
  const item = { type: 'agentMessage', id: `${turn.id}-answer`, text }
  turn.items = [item]
  notify('item/started', { turnId: turn.id, item: { ...item, text: '' } })
  notify('item/agentMessage/delta', { itemId: item.id, turnId: turn.id, delta: text })
  notify('item/completed', { turnId: turn.id, item })
  turn.status = 'completed'
  notify('turn/completed', { turn })
}

const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) {
    return
  }
  const reply = (result) => send({ id, result })
  switch (method) {
    case 'initialize':
      reply({ userAgent: 'codex-guide-stub' })
      break
    case 'thread/start':
    case 'thread/resume':
      readCommandEnv(params)
      reply({ thread: { id: threadId, turns }, model: 'gpt-5.5' })
      break
    case 'thread/read':
      reply({ thread: { id: threadId, turns } })
      break
    case 'model/list':
    case 'skills/list':
      reply({ data: [] })
      break
    case 'turn/start': {
      const turn = { id: `guide-turn-${turns.length + 1}`, status: 'inProgress', items: [] }
      turns.push(turn)
      reply({ turn })
      notify('turn/started', { turn })
      void runTurn(turn, JSON.stringify(params.input))
      break
    }
    default:
      reply({})
  }
})
input.on('close', () => process.exit(0))
