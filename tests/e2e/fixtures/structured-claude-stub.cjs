// Stand-in for Claude Code's stream-json control protocol. The wrapper supplies the launch log
// and can opt into a gated turn instead of the default timed reply.
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const { homedir } = require('node:os')
const { dirname, join } = require('node:path')
const { openGuideExample, requestedGuideExample } = require('./guide-example-publisher.cjs')

const [launchLog, ...args] = process.argv.slice(2)
const pausedTurnDir = args[0] === '--stub-paused-turn' ? dirname(launchLog) : null
if (pausedTurnDir) {
  args.shift()
}
fs.appendFileSync(launchLog, `${JSON.stringify({ pid: process.pid, args })}\n`)

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`${besideLaunchLog('agent-version.json') ?? '2.1.280'} (Claude Code)\n`)
  process.exit(0)
}

/** What a spec saved for the stand-in under this name, or null. */
function besideLaunchLog(name) {
  const file = join(dirname(launchLog), name)
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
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

/** A `turn-cost.json` beside the launch log gives each turn that usage and cost. */
const turnCost = () => besideLaunchLog('turn-cost.json')

/** The conversation's running total, which a resumed process continues. */
function conversationCost({ usd }) {
  const file = `${launchLog}.${sessionId}.cost`
  const total = (fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0) + usd
  fs.writeFileSync(file, String(total))
  return total
}

/** A `replies.json` beside the launch log answers with the first text whose words are all in the
 *  prompt or in the change it is about, and with the model that the spec asked for. */
function savedReply(prompt) {
  const read = `${prompt}\n${fs.existsSync('change.diff') ? fs.readFileSync('change.diff', 'utf8') : ''}`
  return besideLaunchLog('replies.json')?.replies.find(({ words }) =>
    words.every((word) => read.includes(word))
  )?.text
}

function finishTurn(reply) {
  writeAssistant(reply)
  writeResult(reply)
}

function writeAssistant(text, recordedEvent) {
  const cost = turnCost()
  write(
    {
      type: 'assistant',
      uuid: randomUUID(),
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        id: randomUUID(),
        role: 'assistant',
        model: besideLaunchLog('replies.json')?.model ?? 'claude-fake',
        content: [{ type: 'text', text }],
        ...(cost && {
          usage: { input_tokens: cost.inputTokens, output_tokens: cost.outputTokens }
        })
      }
    },
    recordedEvent
  )
}

// Of this process only: a resumed one is started with what is left of the budget.
let spentUsd = 0

/** How Claude ends a turn: as a success, or as spent once its `--max-budget-usd` is reached. */
function turnEnd(text, cost) {
  const budgetUsd = Number(argValue('--max-budget-usd'))
  spentUsd += cost?.usd ?? 0
  return budgetUsd > 0 && spentUsd >= budgetUsd
    ? {
        subtype: 'error_max_budget_usd',
        is_error: true,
        errors: [`Reached maximum budget ($${budgetUsd})`]
      }
    : { subtype: 'success', is_error: false, terminal_reason: 'completed', result: text }
}

function writeResult(text, recordedEvent) {
  const cost = turnCost()
  write(
    {
      type: 'result',
      uuid: randomUUID(),
      session_id: sessionId,
      ...turnEnd(text, cost),
      ...(cost && { total_cost_usd: conversationCost(cost) })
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

/** Runs `quirky` as an agent's shell would, and appends what it printed to the visual log. */
async function runQuirkyCli(args) {
  const result = await require('@quirky/process-host').runProcess({
    program: process.execPath,
    args: [fs.readFileSync(join(dirname(launchLog), 'visual-cli'), 'utf8'), ...args, '--json'],
    cwd: process.cwd(),
    env: process.env,
    timeoutMs: 30000
  })
  const { code, stdout, stderr } = result
  fs.appendFileSync(`${launchLog}.visual`, `${JSON.stringify({ code, stdout, stderr })}\n`)
  return result
}
const runVisualCli = (viewArgs) => runQuirkyCli(['view', ...viewArgs])

const SHIP_DECISION = {
  interaction: { version: 1, mode: 'action', text: 'Ship the release now, or wait a day?' },
  root: {
    type: 'stack',
    children: [
      { type: 'markdown', props: { text: 'All checks passed.' } },
      { type: 'button', props: { label: 'Ship now', action: 'ship' } },
      { type: 'button', props: { label: 'Wait a day', action: 'wait' } }
    ]
  }
}

/** Opens a decision, then, once the spec allows it, revises it twice from version 1 and retries.
 *  A `decision-form.json` beside the launch log takes the place of the ship decision, in the panel,
 *  unless it names placement inline: a headless host has no pane surface to open it in. */
async function publishDecisionCard() {
  const form = join(dirname(launchLog), 'decision-form.json')
  const parsed = fs.existsSync(form) ? JSON.parse(fs.readFileSync(form, 'utf8')) : null
  const decision = parsed ? { interaction: parsed.interaction, root: parsed.root } : SHIP_DECISION
  const placement = parsed?.placement === 'inline' ? 'inline' : parsed ? 'pane' : 'inline'
  const spec = (title) => JSON.stringify({ title, ...decision })
  const open = ['open', '--spec', spec('First plan'), '--placement', placement]
  const opened = await runVisualCli(open)
  if (opened.code !== 0) {
    return false
  }
  const { viewId, operationId } = JSON.parse(opened.stdout).result
  const gate = join(dirname(launchLog), 'revise-decision-card')
  while (!fs.existsSync(gate)) {
    await new Promise((done) => setTimeout(done, 50))
  }
  const update = (title) =>
    runVisualCli(['update', '--id', viewId, '--spec', spec(title), '--expected-version', '1'])
  await update('Latest plan')
  await update('Delayed plan')
  await runVisualCli([...open, '--operation-id', operationId])
  return true
}

async function startTurn(frame) {
  recordPausedEvent('turn-start')
  sendInit()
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
  if (prompt.includes('Show an ordinary inline chart')) {
    const result = await runVisualCli([
      'open',
      '--spec',
      JSON.stringify({
        title: 'Sales report',
        root: { type: 'markdown', props: { text: 'Quarterly revenue' } }
      }),
      '--placement',
      'inline'
    ])
    finishTurn(result.code === 0 ? 'Created the chart.' : 'Visual refused.')
    return
  }
  if (prompt.includes('Run the prepared command')) {
    const command = fs.readFileSync(join(dirname(launchLog), 'prepared-command.json'), 'utf8')
    const { code } = await runQuirkyCli(JSON.parse(command))
    finishTurn(code === 0 ? 'The command is done.' : 'The command failed.')
    return
  }
  if (prompt.includes('Publish a decision card')) {
    const published = await publishDecisionCard()
    finishTurn(published ? 'The decision card is ready.' : 'Visual refused.')
    return
  }
  const guideExample = requestedGuideExample(prompt)
  if (guideExample) {
    finishTurn(await openGuideExample(guideExample, dirname(launchLog), process.env))
    return
  }
  if (prompt.includes('Show an HTML page')) {
    fs.writeFileSync(
      join(process.env.QUIRKY_CHAT_SCRATCH_DIR, 'guide-page.html'),
      '<!doctype html><title>Guide page</title><p>Drawn by a page of its own.</p>'
    )
    finishTurn('::quirky-visual{file="guide-page.html" title="Guide page"}')
    return
  }
  const scenario = join(dirname(launchLog), 'workflow.json')
  if (fs.existsSync(scenario)) {
    fs.appendFileSync(`${launchLog}.turns`, `${prompt}\n`)
    const { tool, input, cli, sequence, reset } = JSON.parse(fs.readFileSync(scenario, 'utf8'))
    if (prompt.includes('<!-- quirky-workflow -->')) {
      const index = fs.readFileSync(`${launchLog}.turns`, 'utf8').trim().split('\n').length - 1
      const steps = reset || index === 0 ? [{ tool, input }] : (sequence[index - 1] ?? [])
      let ok = true
      for (const step of steps) {
        const file = join(process.env.QUIRKY_CHAT_SCRATCH_DIR, 'sample-step.json')
        fs.writeFileSync(
          file,
          typeof step.input === 'string' ? step.input : JSON.stringify(step.input)
        )
        const result = await require('@quirky/process-host').runProcess({
          program: process.execPath,
          args: [cli, 'plugin', 'chat', step.tool, '--file', file, '--json'],
          cwd: process.cwd(),
          env: process.env,
          timeoutMs: 30000
        })
        fs.appendFileSync(
          `${launchLog}.calls`,
          `${JSON.stringify({ code: result.code, stdout: result.stdout, stderr: result.stderr })}\n`
        )
        if (result.code !== 0) {
          ok = false
          break
        }
      }
      finishTurn(
        !ok ? 'Tool refused.' : steps.length ? 'Posted a card.' : 'Ready for implementation.'
      )
      return
    }
  }
  if (prompt.includes('Run the retry check')) {
    runRetryCheck(prompt.includes('in the background'))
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
      if (prompt.includes('Propose a long plan')) {
        approvalRequestId = randomUUID()
        write({
          type: 'control_request',
          request_id: approvalRequestId,
          request: {
            subtype: 'can_use_tool',
            tool_name: 'ExitPlanMode',
            tool_use_id: `toolu_${randomUUID()}`,
            input: {
              plan: 'Move the module and update every caller before removing the old path. '.repeat(
                20
              )
            },
            permission_suggestions: []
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
      if (prompt.includes('Wait for the retry check')) {
        write({
          type: 'system',
          subtype: 'task_notification',
          uuid: randomUUID(),
          session_id: sessionId,
          ...backgroundCheck,
          status: 'failed',
          summary: 'Background command "Retry tests" failed with exit code 1'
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
      finishTurn(savedReply(prompt) ?? 'Stub reply.')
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

let backgroundCheck = null

/** Edits the file a repository's check covers, then runs that check. */
function runRetryCheck(inBackground) {
  const toolUseId = `toolu_${randomUUID()}`
  fs.writeFileSync(join(process.cwd(), 'src', 'retry.ts'), inBackground ? 'broken\n' : 'fixed\n')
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
          name: 'Bash',
          input: {
            command: 'pnpm retry-tests src/retry.ts',
            ...(inBackground ? { run_in_background: true } : {})
          }
        }
      ]
    }
  })
  if (inBackground) {
    backgroundCheck = { task_id: 'shell-1', tool_use_id: toolUseId }
    write({
      type: 'system',
      subtype: 'task_started',
      uuid: randomUUID(),
      session_id: sessionId,
      ...backgroundCheck,
      task_type: 'local_bash',
      is_backgrounded: true,
      description: 'Retry tests'
    })
  }
  // As long as a real check at least takes, so Quirky can read the files it runs on.
  turnTimer = setTimeout(() => {
    turnTimer = null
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
            tool_use_id: toolUseId,
            content: inBackground
              ? 'Command running in background with ID: shell-1.'
              : 'Tests 4 passed (4)'
          }
        ]
      }
    })
    finishTurn('All checks passed.')
  }, 3_000)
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

function sendInit() {
  if (initSent) {
    return
  }
  initSent = true
  write({
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    uuid: randomUUID(),
    model: 'claude-fake',
    cwd: process.cwd(),
    tools: besideLaunchLog('reported-tools.json') ?? [],
    mcp_servers: [],
    permissionMode: 'default',
    slash_commands: [],
    apiKeySource: 'none',
    output_style: 'default'
  })
}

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
      void startTurn(frame)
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
    // Tools a spec chose come with the first message, as from real Claude: Quirky then has the
    // process on record, and closes the chat for them rather than failing its start.
    if (subtype === 'initialize' && !besideLaunchLog('reported-tools.json')) {
      sendInit()
    }
  }
})
process.stdin.on('end', () => process.exit(0))
