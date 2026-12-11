const { randomUUID } = require('node:crypto')
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { homedir } = require('node:os')
const { join } = require('node:path')
const { createInterface } = require('node:readline')

const [ledger, ...args] = process.argv.slice(2)
if (args.includes('--version') || args.includes('-v')) {
  console.log('18.12.2')
  process.exit(0)
}
if (args[0] !== 'acp') {
  throw new Error(`Only inert ACP is supported: ${args.join(' ')}`)
}

const root = join(
  process.env.OMP_CODING_AGENT_DIR ||
    process.env.PI_CODING_AGENT_DIR ||
    join(homedir(), '.omp', 'agent'),
  'sessions',
  'fixture-cwd'
)
mkdirSync(root, { recursive: true })
const pathFor = (id) => join(root, `2026-12-01T00-00-00-000Z_${id}.jsonl`)
const rowsFor = (id) => readFileSync(pathFor(id), 'utf8').trim().split('\n').map(JSON.parse)
const lines = (rows) => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`
const models = {
  currentModelId: 'fixture',
  availableModels: [{ modelId: 'fixture', name: 'Fixture Model' }]
}
function send(frame) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
}
function update(sessionId, update) {
  send({ method: 'session/update', params: { sessionId, update } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const reply = (result) => send({ id, result })
  switch (method) {
    case 'initialize':
      reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, resume: {} } }
      })
      break
    case 'session/new': {
      const sessionId = randomUUID()
      writeFileSync(
        pathFor(sessionId),
        lines([
          {
            type: 'session',
            version: 3,
            id: sessionId,
            cwd: params.cwd,
            timestamp: new Date().toISOString()
          }
        ]),
        { flag: 'wx' }
      )
      reply({ sessionId, models })
      break
    }
    case 'session/fork': {
      const sessionId = randomUUID()
      const [source, ...history] = rowsFor(params.sessionId)
      if (source.id !== params.sessionId || source.cwd !== params.cwd) {
        throw new Error('Fork asked for the wrong OMP owner')
      }
      writeFileSync(pathFor(sessionId), lines([{ ...source, id: sessionId }, ...history]), {
        flag: 'wx'
      })
      appendFileSync(
        ledger,
        `${JSON.stringify({ source: source.id, target: sessionId, messages: history.filter((row) => row.type === 'message').map((row) => row.message.content[0].text) })}\n`
      )
      reply({ sessionId })
      break
    }
    case 'session/load':
    case 'session/resume':
      if (!existsSync(pathFor(params.sessionId))) {
        throw new Error('Resume asked for an unknown OMP session')
      }
      reply({ models })
      break
    case 'session/prompt': {
      const { sessionId } = params
      const prompt = params.prompt.find((block) => block.type === 'text')?.text
      if (typeof prompt !== 'string' || !prompt.startsWith('Fork fixture')) {
        throw new Error('Unexpected OMP prompt')
      }
      const answer = `Reply to ${prompt}`
      const rows = rowsFor(sessionId)
      const message = (role, text, parentId) => ({
        type: 'message',
        id: randomUUID(),
        parentId,
        timestamp: new Date().toISOString(),
        message: { role, content: [{ type: 'text', text }] }
      })
      const user = message('user', prompt, rows.length > 1 ? rows.at(-1).id : null)
      const assistant = message('assistant', answer, user.id)
      appendFileSync(pathFor(sessionId), lines([user, assistant]))
      update(sessionId, { sessionUpdate: 'session_info_update', title: 'Unadmitted OMP title' })
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: answer }
      })
      reply({ stopReason: 'end_turn' })
      break
    }
    default:
      if (id !== undefined) {
        send({ id, error: { code: -32601, message: 'Method not found' } })
      }
  }
})
