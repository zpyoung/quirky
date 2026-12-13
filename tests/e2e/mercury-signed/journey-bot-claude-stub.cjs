// Stand-in for the Claude CLI under the Shepherd journey's bot chats. It speaks the stream-json
// control protocol the agent SDK drives, asks permission for each call to the bot's one `quirky`
// tool exactly as the CLI does, and reaches that tool only through the SDK's own MCP channel, so
// every write the host records came from the bot session that carries the assignment. What each
// bot does is scripted here, keyed by the assignment its wake names; nothing here writes a store.
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const [configPath, ...args] = process.argv.slice(2)
// read again on every wake: the spec writes the bot ids only once the bots exist
let config = readConfig()

function readConfig() {
  return JSON.parse(fs.readFileSync(configPath, 'utf8'))
}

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

const sessionId = argValue('--session-id') ?? argValue('--resume') ?? randomUUID()
const TOOL = 'mcp__quirky__quirky'

function trace(entry) {
  fs.appendFileSync(config.traceLog, `${JSON.stringify({ at: Date.now(), sessionId, ...entry })}\n`)
}

function write(frame) {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

const pending = new Map()

function controlRequest(request) {
  const requestId = randomUUID()
  return new Promise((resolve) => {
    pending.set(requestId, resolve)
    write({ type: 'control_request', request_id: requestId, request })
  })
}

// far from the ids the SDK uses for its own calls to the same server
let mcpId = 700_000
let mcpReady = null

function mcp(method, params) {
  const message = method.startsWith('notifications/')
    ? { jsonrpc: '2.0', method, params }
    : { jsonrpc: '2.0', id: ++mcpId, method, params }
  return controlRequest({ subtype: 'mcp_message', server_name: 'quirky', message })
}

function connectMcp() {
  mcpReady ??= (async () => {
    await mcp('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'journey-bot-stub', version: '1.0.0' }
    })
    await mcp('notifications/initialized', {})
  })()
  return mcpReady
}

function assistant(content) {
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: { id: randomUUID(), role: 'assistant', model: 'claude-fake', content }
  })
}

/** One call to the bot's `quirky` tool: shown, permitted by the host, then run through the SDK. */
async function quirky(verb, verbArgs) {
  const toolUseId = `toolu_${randomUUID()}`
  const input = { verb, args: verbArgs }
  assistant([{ type: 'tool_use', id: toolUseId, name: TOOL, input }])
  const permission = await controlRequest({
    subtype: 'can_use_tool',
    tool_name: TOOL,
    tool_use_id: toolUseId,
    input,
    permission_suggestions: []
  })
  const decision = permission.response ?? {}
  let output
  if (permission.subtype !== 'success' || decision.behavior !== 'allow') {
    output = { ok: false, error: { code: 'permission_denied', message: String(decision.message) } }
  } else {
    await connectMcp()
    const reply = await mcp('tools/call', {
      name: 'quirky',
      arguments: decision.updatedInput ?? input
    })
    const result = reply.response?.mcp_response?.result
    const text = result?.content?.find((block) => block.type === 'text')?.text
    output =
      typeof text === 'string'
        ? JSON.parse(text)
        : { ok: false, error: { code: 'no_result', message: JSON.stringify(reply) } }
  }
  trace({ verb, args: verbArgs, output })
  write({
    type: 'user',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: JSON.stringify(output) }]
    }
  })
  return output
}

function must(output, what) {
  if (!output.ok) {
    throw new Error(`${what}: ${output.error?.code} ${output.error?.message}`)
  }
  return output.result
}

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(config.pr6Dir, name), 'utf8'))
}

async function tree(assignmentId) {
  const listed = must(await quirky('bot_assignment_list', { assignmentId }), 'read the tree')
  const find = (id) => listed.assignments.find((entry) => entry.assignmentId === id)
  return { all: listed.assignments, find }
}

/** The lead splits the root: the checkout first, then an independent monitor of what it delivered. */
async function lead(assignmentId) {
  const { find } = await tree(assignmentId)
  if (find(assignmentId)?.state !== 'open') {
    return 'The root assignment is not open.'
  }
  must(
    await quirky('bot_assignment_delegate', {
      parentAssignmentId: assignmentId,
      key: 'materialize-pr-6',
      title: 'Materialize fork PR #6 at its reviewed head',
      kind: 'implement',
      executor: { kind: 'bot', botId: config.implementerBotId },
      acceptance: [
        `Checked out at exactly ${config.pinnedHead}`,
        `Only ${config.changedFile} changes`
      ]
    }),
    'delegate the checkout'
  )
  return 'Delegated the PR #6 checkout.'
}

async function leadHearsChild(rootId, childId) {
  const { all, find } = await tree(childId)
  const child = find(childId)
  if (child?.kind !== 'implement' || child.result === null || child.headSha === null) {
    return 'Nothing to hand on yet.'
  }
  if (all.some((entry) => entry.kind === 'monitor' && entry.reviewOf === childId)) {
    return 'The delivered head already has a monitor.'
  }
  must(
    await quirky('bot_assignment_delegate', {
      parentAssignmentId: rootId,
      key: 'monitor-pr-6',
      title: 'Monitor PR #6 checks at the delivered head',
      kind: 'monitor',
      executor: { kind: 'bot', botId: config.shepherdBotId },
      reviewOf: childId,
      acceptance: [`Checks judged at ${child.headSha}`]
    }),
    'delegate the monitor'
  )
  return `Asked Shepherd to monitor ${child.headSha.slice(0, 12)}.`
}

function git(cwd, ...gitArgs) {
  let output
  try {
    output = execFileSync('git', gitArgs, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
    }).trim()
  } catch (error) {
    trace({ git: gitArgs, cwd, failed: String(error.stderr ?? error.message) })
    throw error
  }
  trace({ git: gitArgs, cwd, output })
  return output
}

/** A real checkout of the pinned head into an empty directory, checked before anything is reported. */
async function implementer(assignmentId) {
  const { find } = await tree(assignmentId)
  const own = find(assignmentId)
  if (own?.state !== 'open' || own.kind !== 'implement') {
    return 'This implementation is not open.'
  }
  const worktree = fs.mkdtempSync(path.join(config.scratchDir, 'pr-6-'))
  const empty = fs.readdirSync(worktree).length === 0
  trace({ step: 'empty-worktree', worktree, empty })
  if (!empty) {
    return 'The temporary worktree was not empty.'
  }
  git(worktree, 'init', '--quiet')
  git(
    worktree,
    'fetch',
    '--quiet',
    '--no-tags',
    path.join(config.pr6Dir, 'source.git'),
    config.pinnedHead
  )
  git(worktree, 'checkout', '--quiet', '--detach', 'FETCH_HEAD')
  const head = git(worktree, 'rev-parse', 'HEAD')
  const changed = git(worktree, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')
    .split('\n')
    .filter(Boolean)
  const listed = readJson('files.json').map((file) => file.filename)
  const verified =
    head === config.pinnedHead &&
    changed.length === 1 &&
    changed[0] === config.changedFile &&
    JSON.stringify(listed) === JSON.stringify(changed)
  trace({ step: 'verify-checkout', head, changed, listed, verified })
  if (!verified) {
    return `The checkout is not the pinned PR #6 head: ${head} changing ${changed.join(', ')}.`
  }
  must(
    await quirky('bot_assignment_result', {
      assignmentId,
      resultId: 'pr-6-checkout',
      attempt: own.attempt,
      summary: config.resultSummary,
      commitSha: head,
      prUrl: config.prUrl,
      refs: [
        { kind: 'pr', ref: config.prUrl },
        { kind: 'commit', ref: head }
      ]
    }),
    'report the delivered commit'
  )
  return `Delivered ${head}.`
}

/** The head the PR names and the checks GitHub ran on it, as read-only public metadata. */
function prAtHead(headSha) {
  const pull = readJson('pull.json')
  const runs = readJson('check-runs.json')
  const atHead = runs.check_runs.filter((run) => run.head_sha === headSha)
  const complete = runs.total_count === runs.check_runs.length
  const passing = new Set(['success', 'skipped', 'neutral'])
  const green =
    complete &&
    atHead.length > 0 &&
    atHead.length === runs.check_runs.length &&
    atHead.every((run) => run.status === 'completed' && passing.has(run.conclusion))
  return { pull, atHead, green }
}

async function shepherd(assignmentId) {
  const { find } = await tree(assignmentId)
  const own = find(assignmentId)
  const subject = own?.reviewOf ? find(own.reviewOf) : undefined
  if (own?.state !== 'open' || own.kind !== 'monitor' || subject === undefined) {
    return 'There is no open work to monitor.'
  }
  const headSha = subject.headSha
  const { pull, atHead, green } = prAtHead(headSha)
  trace({ step: 'read-pr', headSha, prHead: pull.head?.sha, runs: atHead.length, green })
  if (headSha === null || pull.head?.sha !== headSha || pull.html_url !== config.prUrl) {
    return `PR #6 names ${pull.head?.sha}, not the delivered ${headSha}; nothing recorded.`
  }
  const verdict = green ? 'pass' : 'fail'
  const source = { kind: 'url', ref: `${config.apiBase}/commits/${headSha}/check-runs` }
  must(
    await quirky('bot_assignment_evidence', {
      assignmentId: subject.assignmentId,
      fromAssignmentId: assignmentId,
      kind: 'checks',
      verdict,
      commitSha: headSha,
      refs: [source, ...atHead.slice(0, 19).map((run) => ({ kind: 'check', ref: run.html_url }))]
    }),
    'record the checks'
  )
  must(
    await quirky('bot_assignment_evidence', {
      assignmentId: subject.assignmentId,
      fromAssignmentId: assignmentId,
      kind: 'monitor',
      verdict,
      commitSha: headSha,
      refs: [
        { kind: 'pr', ref: config.prUrl },
        { kind: 'url', ref: `${config.apiBase}/pulls/6` }
      ]
    }),
    'record the monitor'
  )
  const reported = must(
    await quirky('bot_assignment_result', {
      assignmentId,
      resultId: 'pr-6-monitor',
      attempt: own.attempt,
      summary: `PR #6 is at ${headSha}; ${atHead.length} checks there, ${verdict}.`,
      refs: [{ kind: 'pr', ref: config.prUrl }]
    }),
    'report the monitoring'
  )
  // failed checks block the monitor by design; it stays open for you rather than finishing
  if (verdict === 'pass') {
    must(
      await quirky('bot_assignment_complete', {
        assignmentId,
        revision: reported.assignment.revision
      }),
      'finish the monitor'
    )
  }
  return `Checks ${verdict} at ${headSha}.`
}

function promptText(frame) {
  const content = frame.message?.content
  if (typeof content === 'string') {
    return content
  }
  return Array.isArray(content)
    ? content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
    : ''
}

async function runTurn(text) {
  const opening = /\[Quirky: assignment (\S+) \((\w+)\), attempt \d+/.exec(text)
  if (opening) {
    const [, assignmentId, kind] = opening
    if (kind === 'implement') {
      return implementer(assignmentId)
    }
    if (kind === 'monitor') {
      return shepherd(assignmentId)
    }
    return lead(assignmentId)
  }
  const update = /\[Quirky: child assignment (\S+) of (\S+): reported a result/.exec(text)
  if (update) {
    return leadHearsChild(update[2], update[1])
  }
  return 'Nothing for me in this wake.'
}

let turns = Promise.resolve()

function startTurn(frame) {
  write({ ...frame, uuid: frame.uuid ?? randomUUID(), session_id: sessionId, isReplay: true })
  const text = promptText(frame)
  trace({ step: 'wake', text: text.slice(0, 2000) })
  turns = turns.then(async () => {
    config = readConfig()
    let reply
    try {
      reply = await runTurn(text)
    } catch (error) {
      reply = `Stopped: ${error instanceof Error ? error.message : String(error)}`
    }
    trace({ step: 'reply', reply })
    assistant([{ type: 'text', text: reply }])
    write({
      type: 'result',
      subtype: 'success',
      uuid: randomUUID(),
      session_id: sessionId,
      is_error: false,
      terminal_reason: 'completed',
      result: reply
    })
  })
}

const initializeResponse = {
  commands: [],
  models: [{ value: 'default', displayName: 'Default', description: '' }],
  account: {},
  output_style: 'default',
  available_output_styles: ['default']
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
    if (frame?.type === 'control_response') {
      const settle = pending.get(frame.response?.request_id)
      if (settle) {
        pending.delete(frame.response.request_id)
        settle(frame.response)
      }
      continue
    }
    if (frame?.type !== 'control_request') {
      continue
    }
    const subtype = frame.request?.subtype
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
        tools: [TOOL],
        mcp_servers: [{ name: 'quirky', status: 'connected' }],
        permissionMode: 'default',
        slash_commands: [],
        apiKeySource: 'none',
        output_style: 'default'
      })
    }
  }
})
process.stdin.on('end', () => process.exit(0))
