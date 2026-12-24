// A running tool holds a correction's replay until the test releases the command.
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const { dirname, join } = require('node:path')
const readline = require('node:readline')

const [launchLog, ...args] = process.argv.slice(2)
fs.appendFileSync(launchLog, `${JSON.stringify({ pid: process.pid, args })}\n`)
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('2.1.280 (Claude Code)\n')
  process.exit(0)
}

function argValue(name) {
  const joined = args.find((arg) => arg.startsWith(`${name}=`))
  if (joined) {
    return joined.slice(name.length + 1)
  }
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

const sessionId = argValue('--session-id') ?? argValue('--resume') ?? randomUUID()
const gate = join(dirname(launchLog), 'finish-command')
const firstGate = join(dirname(launchLog), 'acknowledge-first')
const toolId = randomUUID()
let correction = null
let timer = null
let active = false
const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const replay = (frame) => write({ ...frame, session_id: sessionId, isReplay: true })
const assistant = (content) =>
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: { id: randomUUID(), role: 'assistant', model: 'claude-fake', content }
  })

function finishCommand() {
  if (!correction || !fs.existsSync(gate)) {
    return
  }
  clearInterval(timer)
  timer = null
  write({
    type: 'user',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolId, content: 'Command finished.' }]
    }
  })
  replay(correction)
  assistant([{ type: 'text', text: 'I can read your correction now.' }])
  write({
    type: 'result',
    subtype: 'success',
    uuid: randomUUID(),
    session_id: sessionId,
    is_error: false,
    terminal_reason: 'completed',
    result: 'I can read your correction now.'
  })
  correction = null
  active = false
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  if (frame.type === 'user') {
    if (active) {
      correction = frame
      timer = setInterval(finishCommand, 25)
    } else {
      active = true
      fs.writeFileSync(join(dirname(launchLog), 'first-received'), 'yes')
      const firstTimer = setInterval(() => {
        if (!fs.existsSync(firstGate)) {
          return
        }
        clearInterval(firstTimer)
        replay(frame)
        assistant([
          {
            type: 'tool_use',
            id: toolId,
            name: 'Bash',
            input: { command: 'wait-for-checks', description: 'Waiting for checks' }
          }
        ])
      }, 25)
    }
    return
  }
  if (frame.type !== 'control_request') {
    return
  }
  const subtype = frame.request.subtype
  if (subtype === 'interrupt') {
    clearInterval(timer)
    timer = null
    active = false
    correction = null
    fs.writeFileSync(join(dirname(launchLog), 'interrupted'), 'yes')
    write({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      session_id: sessionId
    })
  }
  write({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: frame.request_id,
      response:
        subtype === 'initialize'
          ? { commands: [], models: [{ value: 'default', displayName: 'Default' }], account: {} }
          : {}
    }
  })
  if (subtype === 'initialize') {
    write({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      uuid: randomUUID(),
      model: 'claude-fake',
      cwd: process.cwd(),
      tools: ['Bash'],
      mcp_servers: [],
      permissionMode: 'default',
      slash_commands: []
    })
  }
})
process.stdin.on('end', () => process.exit(0))
