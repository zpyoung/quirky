const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } = require('node:fs')
const { homedir } = require('node:os')
const { join } = require('node:path')

const [dir, ...args] = process.argv.slice(2)
if (args.includes('--version') || args.includes('-v')) {
  console.log('2.1.280 (Claude Code)')
  process.exit(0)
}
if (process.platform !== 'darwin' || !process.stdin.isTTY || !process.stdout.isTTY) {
  throw new Error('The permission fixture requires an actual Darwin PTY')
}

const configPath = join(
  process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
  'settings.json'
)
const sessionId = randomUUID()
const rule = '─'.repeat(40)
const show = (...lines) => process.stdout.write(`\x1b[2J\x1b[H${lines.join('\r\n')}\r\n`)
const ready = (completedTurn = false) =>
  completedTurn
    ? show('✻ Brewed for 1s', rule, '❯ ', rule)
    : show(rule, '❯\u00a0Try "fixture"', rule)
let preamble = ''
let pending = false
let activeCase
let turn = Promise.resolve()

function installedHooks(event) {
  const settings = JSON.parse(readFileSync(configPath, 'utf8'))
  const hooks = (settings.hooks?.[event] ?? []).flatMap((entry) => entry.hooks)
  const status = hooks.find(({ command }) => command.includes('/claude-hook.sh"'))
  const decision = hooks.find(({ command }) => command.includes('/claude-worker-approval.sh"'))
  if (!status || (event === 'PermissionRequest' && !decision)) {
    throw new Error(`Expected installed Quirky hooks for ${event}`)
  }
  return event === 'PermissionRequest' && decision
    ? [status.command, decision.command]
    : [status.command]
}

function runHook(command, event) {
  return new Promise((resolve, reject) => {
    // Claude runs the registered command under sh. The real snippet must capture this parent PID.
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'inherit'] })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (data) => (output += data))
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) {
        try {
          resolve(JSON.parse(output))
        } catch (error) {
          reject(error)
        }
      } else {
        reject(new Error(`Managed hook ${event.hook_event_name} exited with ${code}`))
      }
    })
    child.stdin.end(JSON.stringify({ session_id: sessionId, cwd: process.cwd(), ...event }))
  })
}

function post(event, payload = {}) {
  return Promise.all(
    installedHooks(event).map((command) => runHook(command, { hook_event_name: event, ...payload }))
  )
}

function record(name, value) {
  const target = join(dir, name)
  writeFileSync(`${target}.tmp`, JSON.stringify(value))
  renameSync(`${target}.tmp`, target)
}

function fail(error) {
  record('pty-error', String(error))
  console.error(error)
  process.exit(1)
}

async function permission({ id, agentId }) {
  const prompt_id = randomUUID()
  const scope = { prompt_id, ...(agentId ? { agent_id: agentId } : {}) }
  const tool = { ...scope, tool_name: 'Bash', tool_input: { command: `printf ${id}` } }
  await post('UserPromptSubmit', { prompt_id, prompt: 'Review inert permission fixture' })
  await post('PreToolUse', { ...tool, tool_use_id: `toolu-${id}` })
  show('Run inert fixture command?', '❯ 1. Yes', '  2. No', 'Esc to cancel')
  const withdraw = setInterval(() => {
    if (existsSync(join(dir, `withdraw-${id}`))) {
      clearInterval(withdraw)
      void post('Stop', { prompt_id }).catch(fail)
    }
  }, 25)
  try {
    const replies = await post('PermissionRequest', tool)
    record(`reply-${id}`, replies)
    const deadline = Date.now() + 15_000
    while (!existsSync(join(dir, `finish-${id}`)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await post('Stop', { prompt_id })
    ready(true)
    record(`finished-${id}`, true)
  } finally {
    clearInterval(withdraw)
  }
}

async function main() {
  process.title = 'claude'
  record('pty-identity', { pid: process.pid, platform: process.platform, sessionId })
  process.stdin.setRawMode(true)
  process.stdin.on('data', (chunk) => {
    if (activeCase) {
      appendFileSync(join(dir, `keystrokes-${activeCase}`), chunk)
    }
    if (!activeCase && !pending) {
      preamble += chunk.toString()
      if (preamble.includes('--type worker_done') && /[\r\n]$/.test(preamble)) {
        preamble = ''
        const prompt_id = randomUUID()
        turn = post('UserPromptSubmit', {
          prompt_id,
          prompt: 'Inert worker received its brief'
        }).catch(fail)
      }
    }
  })
  process.stdin.resume()
  process.stdout.write('\x1b]0;✳ Claude Code\x07')
  await post('SessionStart', { source: 'startup' })
  ready()
  const seen = new Set()
  setInterval(() => {
    const reset = join(dir, 'reset-preamble')
    if (!pending && activeCase && existsSync(reset) && !existsSync(join(dir, 'preamble-reset'))) {
      activeCase = undefined
      record('preamble-reset', true)
    }
    const request = join(dir, 'pty-request')
    if (pending || !existsSync(request)) {
      return
    }
    const next = JSON.parse(readFileSync(request, 'utf8'))
    if (seen.has(next.id)) {
      return
    }
    seen.add(next.id)
    activeCase = next.id
    pending = true
    void turn
      .then(() => permission(next))
      .catch(fail)
      .finally(() => {
        pending = false
      })
  }, 25)
}

void main().catch(fail)
