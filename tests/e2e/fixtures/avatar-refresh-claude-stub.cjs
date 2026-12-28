const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { homedir } = require('node:os')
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
let inputTokens = 0
let initialized = false

function write(frame) {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

function answer(frame) {
  const prompt = JSON.stringify(frame.message ?? '')
  const scenario = JSON.parse(
    fs.readFileSync(path.join(path.dirname(launchLog), 'avatar-refresh.json'), 'utf8')
  )
  fs.appendFileSync(`${launchLog}.avatar-turns`, `${prompt}\n`)
  const seed = prompt.includes("You are the user's avatar:")
  if (!seed && scenario.recoveryCrashPrompt && prompt.includes(scenario.recoveryCrashPrompt)) {
    // SC-5 only: the child receiving this conversation's send exits on its own.
    // No success/result frame: production must observe and recover a real unexpected exit.
    process.stderr.write('Avatar recovery fixture requested unexpected exit\n', () =>
      process.exit(1)
    )
    return
  }
  const full = !seed && prompt.includes(scenario.question)
  inputTokens = full ? (scenario.inputTokens ?? 160000) : 1000
  const gated = !seed && scenario.gatePrompt && prompt.includes(scenario.gatePrompt)
  const text = gated
    ? scenario.gateReply
    : full
      ? scenario.answer
      : seed
        ? prompt.includes('Your earlier context was cleared.')
          ? scenario.refreshReply
          : 'Ready to watch your jobs.'
        : scenario.otherReply
  const replay = {
    ...frame,
    uuid: frame.uuid ?? randomUUID(),
    session_id: sessionId,
    isReplay: true
  }
  const transcriptDir = path.join(
    process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
    'projects',
    'quirky-e2e-stub'
  )
  fs.mkdirSync(transcriptDir, { recursive: true })
  fs.appendFileSync(
    path.join(transcriptDir, `${sessionId}.jsonl`),
    `${JSON.stringify({ ...replay, sessionId, parentUuid: null })}\n`
  )
  write(replay)
  const finish = () => {
    write({
      type: 'assistant',
      uuid: randomUUID(),
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        id: randomUUID(),
        role: 'assistant',
        model: 'claude-fake',
        content: [{ type: 'text', text }],
        usage: { input_tokens: inputTokens, output_tokens: 100 }
      }
    })
    write({
      type: 'result',
      subtype: 'success',
      uuid: randomUUID(),
      session_id: sessionId,
      is_error: false,
      terminal_reason: 'completed',
      result: text,
      modelUsage: { 'claude-fake': { contextWindow: 200000 } }
    })
  }
  if (gated) {
    const timer = setInterval(() => {
      if (fs.existsSync(scenario.gateFile)) {
        clearInterval(timer)
        finish()
      }
    }, 25)
  } else {
    finish()
  }
}

const lines = readline.createInterface({ input: process.stdin })
lines.on('line', (line) => {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  if (frame.type === 'user') {
    answer(frame)
    return
  }
  if (frame.type !== 'control_request') {
    return
  }
  const subtype = frame.request?.subtype
  let response = {}
  if (subtype === 'initialize') {
    response = {
      commands: [],
      models: [{ value: 'default', displayName: 'Default', description: '' }],
      account: {},
      output_style: 'default',
      available_output_styles: ['default']
    }
  } else if (subtype === 'get_context_usage') {
    response = {
      model: 'claude-fake',
      totalTokens: inputTokens,
      rawMaxTokens: 200000,
      percentage: inputTokens / 2000,
      categories: []
    }
  }
  write({
    type: 'control_response',
    response: { subtype: 'success', request_id: frame.request_id, response }
  })
  if (subtype === 'initialize' && !initialized) {
    initialized = true
    write({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      uuid: randomUUID(),
      model: 'claude-fake',
      cwd: process.cwd(),
      tools: ['mcp__quirky__quirky'],
      mcp_servers: [{ name: 'quirky', status: 'connected' }],
      permissionMode: 'default',
      slash_commands: [],
      apiKeySource: 'none',
      output_style: 'default'
    })
  }
})
lines.on('close', () => process.exit(0))
