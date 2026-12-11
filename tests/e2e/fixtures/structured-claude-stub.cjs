// Stand-in for Claude Code's stream-json control protocol. The wrapper supplies the launch log
// and can opt into a gated turn instead of the default timed reply.
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const { homedir } = require('node:os')
const { dirname, join } = require('node:path')

const [launchLog, ...args] = process.argv.slice(2)
const pausedTurnDir = args[0] === '--stub-paused-turn' ? dirname(launchLog) : null
if (pausedTurnDir) {
  args.shift()
}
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
  return index !== -1 ? args[index + 1] : undefined
}

const conversationId = argValue('--session-id') ?? argValue('--resume')
const sessionId = conversationId ?? randomUUID()

function recordPausedEvent(event) {
  if (pausedTurnDir && conversationId) {
    fs.appendFileSync(join(pausedTurnDir, 'provider-events.log'), `${event} ${process.pid}\n`)
  }
}

function write(frame, recordedEvent) {
  const line = `${JSON.stringify(frame)}\n`
  if (!recordedEvent) {
    process.stdout.write(line)
    return
  }
  process.stdout.write(line, (error) => {
    if (error) {
      throw error
    }
    recordPausedEvent(recordedEvent)
  })
}
const initializeResponse = {
  commands: [],
  models: [{ value: 'default', displayName: 'Default', description: '' }],
  account: {},
  output_style: 'default',
  available_output_styles: ['default']
}

// A prompt containing "slow" runs until it is interrupted.
const TURN_MS = 500
const SLOW_TURN_MS = 60_000
let turnTimer = null
const transcriptDir = join(
  process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
  'projects',
  'quirky-e2e-stub'
)
let questionRequestId = null
let approvalRequestId = null
let promptSuggestions = false

function finishTurn(reply) {
  writeAssistant(reply)
  writeResult(reply)
}

function writeAssistant(text, recordedEvent) {
  write(
    {
      type: 'assistant',
      uuid: randomUUID(),
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        id: randomUUID(),
        role: 'assistant',
        model: 'claude-fake',
        content: [{ type: 'text', text }]
      }
    },
    recordedEvent
  )
}

function writeResult(text, recordedEvent) {
  write(
    {
      type: 'result',
      subtype: 'success',
      uuid: randomUUID(),
      session_id: sessionId,
      is_error: false,
      terminal_reason: 'completed',
      result: text
    },
    recordedEvent
  )
}

function waitForGate(name, proceed) {
  const path = join(pausedTurnDir, name)
  const check = () => {
    if (fs.existsSync(path)) {
      turnTimer = null
      proceed()
    } else {
      turnTimer = setTimeout(check, 25)
    }
  }
  check()
}

function startTurn(frame) {
  recordPausedEvent('turn-start')
  // The CLI's --replay-user-messages echo, which opens the turn.
  const replay = {
    ...frame,
    uuid: frame.uuid ?? randomUUID(),
    session_id: sessionId,
    isReplay: true
  }
  fs.mkdirSync(transcriptDir, { recursive: true })
  const path = join(transcriptDir, `${sessionId}.jsonl`)
  const prompt = JSON.stringify(frame.message ?? '')
  if (prompt.includes('Fork fixture')) {
    write(replay)
    writeForkTurn(path, replay)
    return
  }
  fs.appendFileSync(path, `${JSON.stringify({ ...replay, sessionId, parentUuid: null })}\n`)
  write(replay)
  if (pausedTurnDir) {
    const reply = 'Claude wrote this while Quirky was closed.'
    waitForGate('continue', () => {
      writeAssistant(reply, 'offline-output')
      waitForGate('finish', () => writeResult(reply, 'result'))
    })
    return
  }
  const historySize = prompt.match(/Fixture history rows: (\d+)/u)
  if (historySize) {
    writeHistoryTurn(Number(historySize[1]))
    return
  }
  turnTimer = setTimeout(
    () => {
      turnTimer = null
      if (prompt.includes('Trigger the Claude quota limit')) {
        const text = "You've hit your limit"
        write({
          type: 'rate_limit_event',
          uuid: randomUUID(),
          session_id: sessionId,
          rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' }
        })
        write({
          type: 'assistant',
          uuid: randomUUID(),
          session_id: sessionId,
          user_message_uuid: replay.uuid,
          is_api_error_message: true,
          error: 'rate_limit',
          api_error: 'usage_limit_reached',
          message: { role: 'assistant', content: [{ type: 'text', text }] }
        })
        write({
          type: 'result',
          subtype: 'success',
          uuid: randomUUID(),
          session_id: sessionId,
          user_message_uuid: replay.uuid,
          is_error: true,
          result: text
        })
        return
      }
      if (prompt.includes('Ask before running the preflight')) {
        approvalRequestId = randomUUID()
        write({
          type: 'control_request',
          request_id: approvalRequestId,
          request: {
            subtype: 'can_use_tool',
            tool_name: 'Bash',
            tool_use_id: `toolu_${randomUUID()}`,
            input: { command: 'printf preflight', description: 'Run the preflight' },
            permission_suggestions: [
              {
                type: 'addRules',
                destination: 'session',
                behavior: 'allow',
                rules: [{ toolName: 'Bash' }]
              }
            ]
          }
        })
        return
      }
      if (prompt.includes('Ask for my release preference')) {
        questionRequestId = randomUUID()
        write({
          type: 'control_request',
          request_id: questionRequestId,
          request: {
            subtype: 'can_use_tool',
            tool_name: 'AskUserQuestion',
            tool_use_id: `toolu_${randomUUID()}`,
            input: {
              questions: [
                {
                  question: 'Which release channel?',
                  header: 'Release',
                  multiSelect: false,
                  options: [
                    { label: 'Stable', description: 'Use the stable channel' },
                    { label: 'Preview', description: 'Use the preview channel' }
                  ]
                }
              ]
            },
            permission_suggestions: []
          }
        })
        return
      }
      if (prompt.includes('Report the opened review card')) {
        const toolId = randomUUID()
        write({
          type: 'assistant',
          uuid: randomUUID(),
          session_id: sessionId,
          parent_tool_use_id: null,
          message: {
            id: randomUUID(),
            role: 'assistant',
            model: 'claude-fake',
            content: [
              {
                type: 'tool_use',
                id: toolId,
                name: 'Bash',
                input: { command: 'glab mr create --fill' }
              }
            ]
          }
        })
        write({
          type: 'user',
          uuid: randomUUID(),
          session_id: sessionId,
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: toolId,
                content: 'https://gitlab.com/fixture/chat/-/merge_requests/42'
              }
            ]
          }
        })
      }
      if (prompt.includes('Delegate the release notes')) {
        writeSubagentTurn()
      }
      if (prompt.includes('Show the compaction marker')) {
        write({
          type: 'system',
          subtype: 'compact_boundary',
          uuid: randomUUID(),
          session_id: sessionId,
          compact_metadata: { trigger: 'auto', pre_tokens: 150_000, post_tokens: 12_000 }
        })
      }
      finishTurn('Stub reply.')
      if (promptSuggestions && prompt.includes('Show the next-message suggestion')) {
        write({
          type: 'prompt_suggestion',
          uuid: randomUUID(),
          session_id: sessionId,
          suggestion: 'Add a focused regression test.'
        })
      }
    },
    prompt.includes('slow') ? SLOW_TURN_MS : TURN_MS
  )
}

function writeForkTurn(path, user) {
  const previous = fs.existsSync(path)
    ? fs
        .readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse)
        .findLast((row) => row.type === 'assistant')
    : undefined
  const { content } = user.message
  const text =
    typeof content === 'string' ? content : content.find((block) => block.type === 'text').text
  const answer = `Reply to ${text}`
  const assistant = {
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      id: randomUUID(),
      role: 'assistant',
      model: 'claude-fake',
      content: [{ type: 'text', text: answer }]
    }
  }
  const title = {
    type: 'system',
    subtype: 'session_title_changed',
    uuid: randomUUID(),
    session_id: sessionId,
    title: 'Unadmitted Claude title'
  }
  const saved = (row, parentUuid) =>
    JSON.stringify({
      ...row,
      sessionId,
      parentUuid,
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      isSidechain: false
    })
  fs.appendFileSync(
    path,
    [
      saved(user, previous?.uuid ?? null),
      saved(assistant, user.uuid),
      saved(title, assistant.uuid)
    ].join('\n') + '\n'
  )
  write(assistant)
  write(title)
  writeResult(answer)
}

function writeHistoryTurn(size) {
  const earlier = randomUUID()
  const first = randomUUID()
  const second = randomUUID()
  writeToolCalls([{ id: earlier, description: 'Earlier invocation' }])
  for (let i = 1; i <= size; i += 1) {
    writeAssistant(`Fixture history line ${i}.`)
  }
  writeToolCalls([
    { id: first, description: 'First retained invocation' },
    { id: second, description: 'Second retained invocation' }
  ])
  writeToolResult(second, 'Second retained result failed.', true)
  writeToolResult(first, 'First retained result completed.', false)
  writeToolResult(earlier, 'Earlier result completed last.', false)
  finishTurn('Fixture history tail.')
}

function writeToolCalls(calls) {
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      id: randomUUID(),
      role: 'assistant',
      model: 'claude-fake',
      content: calls.map(({ id, description }) => ({
        type: 'tool_use',
        id,
        name: 'Bash',
        input: { command: 'printf history-fixture', description }
      }))
    }
  })
}

function writeToolResult(id, content, isError) {
  write({
    type: 'user',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }]
    }
  })
}

function writeSubagentTurn() {
  const toolUseId = `toolu_${randomUUID()}`
  const taskId = `agent_${randomUUID()}`
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      id: randomUUID(),
      role: 'assistant',
      model: 'claude-fake',
      content: [
        {
          type: 'tool_use',
          id: toolUseId,
          name: 'Task',
          input: {
            description: 'Map release notes',
            prompt: 'Inspect the changelog.',
            subagent_type: 'Explore'
          }
        }
      ]
    }
  })
  write({
    type: 'system',
    subtype: 'task_started',
    uuid: randomUUID(),
    session_id: sessionId,
    task_id: taskId,
    tool_use_id: toolUseId,
    task_type: 'local_agent',
    subagent_type: 'Explore',
    description: 'Map release notes'
  })
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: toolUseId,
    message: {
      id: randomUUID(),
      role: 'assistant',
      model: 'claude-fake',
      content: [{ type: 'text', text: 'Subagent inspected the changelog.' }]
    }
  })
  write({
    type: 'user',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'Done' }]
    }
  })
  write({
    type: 'system',
    subtype: 'task_notification',
    uuid: randomUUID(),
    session_id: sessionId,
    task_id: taskId,
    tool_use_id: toolUseId,
    status: 'completed',
    summary: 'Map release notes finished'
  })
}

function interruptTurn() {
  if (!turnTimer) {
    return
  }
  clearTimeout(turnTimer)
  turnTimer = null
  write({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    session_id: sessionId,
    parent_tool_use_id: null
  })
}

let buffer = ''
let initSent = false
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += String(chunk)
  let index
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    let frame
    try {
      frame = line ? JSON.parse(line) : null
    } catch {
      frame = null
    }
    if (frame?.type === 'user') {
      startTurn(frame)
      continue
    }
    if (
      frame?.type === 'control_response' &&
      questionRequestId &&
      frame.response?.request_id === questionRequestId
    ) {
      questionRequestId = null
      finishTurn('Release preference answered.')
      continue
    }
    if (
      frame?.type === 'control_response' &&
      approvalRequestId &&
      frame.response?.request_id === approvalRequestId
    ) {
      approvalRequestId = null
      const decision = frame.response.response?.behavior
      finishTurn(decision === 'allow' ? 'Preflight approved.' : 'Preflight denied.')
      continue
    }
    if (frame?.type !== 'control_request') {
      continue
    }
    const subtype = frame.request?.subtype
    if (subtype === 'initialize') {
      recordPausedEvent('initialize')
      promptSuggestions = frame.request.promptSuggestions === true
    }
    if (subtype === 'interrupt') {
      interruptTurn()
    }
    write({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: frame.request_id,
        response: subtype === 'initialize' ? initializeResponse : {}
      }
    })
    if (subtype === 'initialize' && !initSent) {
      initSent = true
      write({
        type: 'system',
        subtype: 'init',
        session_id: sessionId,
        uuid: randomUUID(),
        model: 'claude-fake',
        cwd: process.cwd(),
        tools: [],
        mcp_servers: [],
        permissionMode: 'default',
        slash_commands: [],
        apiKeySource: 'none',
        output_style: 'default'
      })
    }
  }
})
process.stdin.on('end', () => process.exit(0))
