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
/** @typedef {{ toolUseId: string, taskId: string, description: string }} BuildTask */
/** @typedef {{ requestId: string, callId: string, asker: BuildTask, pending: BuildTask[] }} BuildsApproval */
/** @type {ReturnType<typeof setTimeout> | null} */
let turnTimer = null
const transcriptDir = join(
  process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
  'projects',
  'quirky-e2e-stub'
)
/** @type {string | null} */
let questionRequestId = null
/** @type {string | null} */
let approvalRequestId = null
/** @type {BuildsApproval | null} */
let buildsApproval = null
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

function writeThinking(thinking) {
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      id: randomUUID(),
      role: 'assistant',
      model: 'claude-fake',
      content: [{ type: 'thinking', thinking, signature: 'stub' }]
    }
  })
}

/**
 * @param {string} id
 * @param {string} name
 * @param {object} input
 * @param {string | null} [parent]
 */
function writeToolUse(id, name, input, parent = null) {
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: parent,
    message: {
      id: randomUUID(),
      role: 'assistant',
      model: 'claude-fake',
      content: [{ type: 'tool_use', id, name, input }]
    }
  })
}

/**
 * @param {string} toolUseId
 * @param {string} content
 * @param {boolean} [isError]
 * @param {string | null} [parent]
 */
function writeToolResult(toolUseId, content, isError = false, parent = null) {
  write({
    type: 'user',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: parent,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }]
    }
  })
}

function writeBash(command, output, isError = false) {
  const id = `toolu_${randomUUID()}`
  writeToolUse(id, 'Bash', { command })
  writeToolResult(id, output, isError)
}

// SC-4 and SC-8: each result waits for its gate file, so the test sets the stamped interval.
/** @type {ReturnType<typeof fs.watch> | null} */
let timedGateWatcher = null

function waitForTimedRelease(fileName, proceed) {
  const gateDir = dirname(launchLog)
  const gatePath = join(gateDir, fileName)
  if (fs.existsSync(gatePath)) {
    proceed()
    return
  }
  timedGateWatcher = fs.watch(gateDir, (_event, changed) => {
    if (String(changed ?? '') === fileName && fs.existsSync(gatePath)) {
      timedGateWatcher?.close()
      timedGateWatcher = null
      proceed()
    }
  })
  if (fs.existsSync(gatePath)) {
    timedGateWatcher?.close()
    timedGateWatcher = null
    proceed()
  }
}

function writeGatedBash(command, output, gateFile, done) {
  const id = `toolu_${randomUUID()}`
  writeToolUse(id, 'Bash', { command })
  waitForTimedRelease(gateFile, () => {
    writeToolResult(id, output)
    done()
  })
}

function writeTimedCallsTurn() {
  writeAssistant('Timing two calls against the host clock.')
  writeGatedBash('timed-short-call', 'short output', 'timed-short-result', () => {
    writeGatedBash('timed-long-call', 'long output', 'timed-long-result', () => {
      finishTurn('The timed calls finished.')
    })
  })
}

// SC-1, SC-4 and SC-15: prose, one run of a thought and four commands, then two replies in a row.
// "SkillFileSheet" appears only in the third command's output, so find reaches it only folded.
function writeSkillsMapTurn() {
  writeAssistant('Reading how native chat ships skills.')
  writeThinking('Map where skills load from before reading the picker.')
  writeBash('ls src/main/native-chat', 'shared-skills\nskill-files.ts')
  writeBash('rg -n loadSharedSkills src/main', 'src/main/native-chat/shared-skills/index.ts:4')
  writeBash(
    'rg -ln SkillFile src/renderer',
    'src/renderer/src/components/chat/turn/SkillFileSheet.tsx\n' +
      'src/renderer/src/components/chat/turn/SkillFileSheet.test.tsx'
  )
  writeBash('git log --oneline -1', 'a1b2c3d share the picker')
  writeAssistant('The map confirms skills load from one shared folder.')
  finishTurn('The picker and the library read the same files.')
}

// SC-5 and SC-6: a run of eight steps whose sixth, a command, exits 1.
function writeFailingChecksTurn() {
  writeAssistant('Running the checks.')
  writeThinking('Start with the typecheck.')
  writeBash('pnpm typecheck', 'No errors')
  writeBash('pnpm lint', '0 problems')
  writeThinking('Now the unit tests.')
  writeBash('pnpm vitest run src/shared', '12 passed')
  writeBash(
    'pnpm vitest run src/main/native-chat/shared-skills',
    'Exit code 1\nFAIL shared-skills.test.ts > loads the library',
    true
  )
  writeBash('pnpm vitest run src/renderer', '40 passed')
  writeBash('pnpm build:check', 'Build ok')
  finishTurn('One check failed: shared-skills.')
}

// SC-2: a short reply, then one holding a 140-character line of code.
function writeWideCodeTurn() {
  writeAssistant('Short note.')
  finishTurn(`Here is the line:\n\n\`\`\`ts\nconst wide = '${'w'.repeat(125)}'\n\`\`\`\n`)
}

// SC-16: four replies, each its own assistant message.
function writeFourRepliesTurn() {
  writeAssistant('Reply one.')
  writeAssistant('Reply two.')
  writeAssistant('Reply three.')
  finishTurn('Reply four.')
}

const BUILD_TASKS = ['Build T1', 'Build T2', 'Build T3', 'Build T4', 'Build T5']
const GATED_COMMAND = 'pnpm vitest run src/main/native-chat/shared-skills'

// SC-12 and SC-13: five subagents; T1 finishes, T3 asks to run a command, the rest keep working
// until the owner answers, as the captured CLI frames in claude-subagent-permission-frames.json do.
function startBuildsTurn() {
  writeAssistant('Starting five builds.')
  const tasks = BUILD_TASKS.map((description) => {
    const toolUseId = `toolu_${randomUUID()}`
    const taskId = `a${randomUUID().replaceAll('-', '').slice(0, 16)}`
    writeToolUse(toolUseId, 'Agent', {
      description,
      prompt: `${description}.`,
      subagent_type: 'general-purpose',
      run_in_background: false
    })
    write({
      type: 'system',
      subtype: 'task_started',
      uuid: randomUUID(),
      session_id: sessionId,
      task_id: taskId,
      tool_use_id: toolUseId,
      task_type: 'local_agent',
      subagent_type: 'general-purpose',
      description
    })
    return { toolUseId, taskId, description }
  })
  finishBuildTask(tasks[0])
  const asker = tasks[2]
  const callId = `toolu_${randomUUID()}`
  const input = { command: GATED_COMMAND, description: 'Run the shared skills tests' }
  writeToolUse(callId, 'Bash', input, asker.toolUseId)
  const requestId = randomUUID()
  buildsApproval = { requestId, callId, asker, pending: tasks.slice(1) }
  write({
    type: 'control_request',
    request_id: requestId,
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      display_name: 'Bash',
      input,
      description: input.description,
      permission_suggestions: [],
      tool_use_id: callId,
      agent_id: asker.taskId
    }
  })
}

/** @param {BuildTask} task */
function finishBuildTask(task) {
  write({
    type: 'system',
    subtype: 'task_notification',
    uuid: randomUUID(),
    session_id: sessionId,
    task_id: task.taskId,
    tool_use_id: task.toolUseId,
    status: 'completed',
    summary: `${task.description} finished`
  })
  writeToolResult(task.toolUseId, `${task.description} finished`)
}

/** @param {boolean} allowed */
function finishBuildsTurn(allowed) {
  if (!buildsApproval) {
    return
  }
  const { callId, asker, pending } = buildsApproval
  buildsApproval = null
  writeToolResult(callId, allowed ? '3 passed' : 'Denied', !allowed, asker.toolUseId)
  for (const task of pending) {
    finishBuildTask(task)
  }
  finishTurn('All five builds finished.')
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
  if (!pausedTurnDir) {
    throw new Error('waitForGate requires a paused turn directory')
  }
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
  fs.appendFileSync(
    join(transcriptDir, `${sessionId}.jsonl`),
    `${JSON.stringify({ ...replay, sessionId, parentUuid: null })}\n`
  )
  write(replay)
  if (pausedTurnDir) {
    const reply = 'Claude wrote this while Quirky was closed.'
    waitForGate('continue', () => {
      writeAssistant(reply, 'offline-output')
      waitForGate('finish', () => writeResult(reply, 'result'))
    })
    return
  }
  const prompt = JSON.stringify(frame.message ?? '')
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
      if (prompt.includes('Replay a timed work run')) {
        writeTimedCallsTurn()
        return
      }
      if (prompt.includes('Replay the skills map')) {
        writeSkillsMapTurn()
        return
      }
      if (prompt.includes('Replay the failing checks')) {
        writeFailingChecksTurn()
        return
      }
      if (prompt.includes('Replay a wide code reply')) {
        writeWideCodeTurn()
        return
      }
      if (prompt.includes('Write four replies while I am away')) {
        writeFourRepliesTurn()
        return
      }
      if (prompt.includes('Start the five builds')) {
        startBuildsTurn()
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
  timedGateWatcher?.close()
  timedGateWatcher = null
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
    if (
      frame?.type === 'control_response' &&
      buildsApproval &&
      frame.response?.request_id === buildsApproval.requestId
    ) {
      finishBuildsTurn(frame.response.response?.behavior === 'allow')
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
