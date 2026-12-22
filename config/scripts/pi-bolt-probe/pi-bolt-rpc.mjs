import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'

const STOP_GRACE_MS = 3000
const STDERR_LIMIT = 8000

const execFileAsync = promisify(execFile)

async function listDescendants(rootPid) {
  const { stdout } = await execFileAsync('/bin/ps', ['-A', '-o', 'pid=,ppid='])
  const processes = stdout
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
  const found = [rootPid]
  for (const parent of found) {
    found.push(...processes.filter(([, ppid]) => ppid === parent).map(([pid]) => pid))
  }
  return found.slice(1)
}

function killIfRunning(pid, signal) {
  try {
    process.kill(pid, signal)
  } catch {
    // already gone
  }
}

function settleWithin(promise, timeoutMs, message) {
  if (timeoutMs === undefined) {
    return promise
  }
  let timer
  const expired = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs)
  })
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer))
}

/**
 * Starts `pi-bolt --mode rpc` in its own process group with only `extensionPath` loaded.
 * `args` are appended to the fixed flags.
 *
 * The returned client has:
 * - `pid`, and `exited`, which resolves when the process is gone
 * - `events`: every record that is not a command response, in arrival order
 * - `stderr()`: the tail of the process's stderr, for debugging only
 * - `send(record)`: writes one raw record, such as an `extension_ui_response`
 * - `request(command, { timeoutMs? })`: resolves with the response `data`, rejects when
 *   `pi-bolt` rejects the command or exits
 * - `waitForEvent(typeOrPredicate, { since?, timeoutMs? })`: resolves with the first matching event
 *   at index `since` or later; `since` defaults to events that have not arrived yet
 * - `prompt(message, { timeoutMs? })`: sends a prompt, waits for `agent_settled` unless an
 *   extension command handled it, and resolves with `{ disposition, events }` for that prompt
 * - `stop()`: ends the process and everything it started; safe to call twice
 */
export function startPiBoltRpc({ command, cwd, env, extensionPath, sessionDir, args = [] }) {
  const child = spawn(
    command,
    [
      '--mode',
      'rpc',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-context-files',
      '--extension',
      extensionPath,
      '--session-dir',
      sessionDir,
      ...args
    ],
    { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] }
  )
  const events = []
  const pending = new Map()
  const waiters = new Set()
  let stderrTail = ''
  let failure = null
  let lastId = 0

  const exited = new Promise((resolve) => {
    child.once('exit', resolve)
    child.once('error', resolve)
  })

  function fail(error) {
    failure ??= error
    for (const { reject } of [...pending.values(), ...waiters]) {
      reject(failure)
    }
    pending.clear()
    waiters.clear()
  }

  function receive(line) {
    let record
    try {
      record = JSON.parse(line)
    } catch {
      return
    }
    if (record.type === 'response' && pending.has(record.id)) {
      const { resolve, reject, type } = pending.get(record.id)
      pending.delete(record.id)
      if (record.success) {
        resolve(record.data)
      } else {
        reject(new Error(`pi-bolt rejected ${type}: ${record.error}`))
      }
      return
    }
    events.push(record)
    for (const waiter of waiters) {
      // a throwing predicate here would take down the whole probe, not just its check
      try {
        if (!waiter.matches(record)) {
          continue
        }
        waiter.resolve(record)
      } catch (error) {
        waiter.reject(error)
      }
      waiters.delete(waiter)
    }
  }

  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      receive(line)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-STDERR_LIMIT)
  })
  child.stdin.on('error', () => {})
  child.once('error', (error) => fail(new Error(`pi-bolt could not start (${error.code})`)))
  const failOnExit = () =>
    fail(new Error(`pi-bolt exited (${child.signalCode ?? `code ${child.exitCode}`})`))
  child.once('close', failOnExit)
  // a surviving grandchild can hold the pipes open, so 'close' alone may never fire
  child.once('exit', () => setTimeout(failOnExit, 500))

  function send(record) {
    child.stdin.write(`${JSON.stringify(record)}\n`)
  }

  function request(commandRecord, { timeoutMs } = {}) {
    if (failure) {
      return Promise.reject(failure)
    }
    lastId += 1
    const id = `probe-${lastId}`
    const response = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, type: commandRecord.type })
    })
    send({ ...commandRecord, id })
    return settleWithin(response, timeoutMs, `no response to ${commandRecord.type}`)
  }

  function waitForEvent(typeOrPredicate, { since = events.length, timeoutMs } = {}) {
    const matches =
      typeof typeOrPredicate === 'function'
        ? typeOrPredicate
        : (event) => event.type === typeOrPredicate
    const seen = events.slice(since).find(matches)
    if (seen) {
      return Promise.resolve(seen)
    }
    if (failure) {
      return Promise.reject(failure)
    }
    let waiter
    const arrived = new Promise((resolve, reject) => {
      waiter = { matches, resolve, reject }
      waiters.add(waiter)
    })
    return settleWithin(arrived, timeoutMs, 'the expected event did not arrive').finally(() =>
      waiters.delete(waiter)
    )
  }

  async function prompt(message, { timeoutMs } = {}) {
    const since = events.length
    const { disposition } = await request({ type: 'prompt', message }, { timeoutMs })
    if (disposition !== 'handled') {
      await waitForEvent('agent_settled', { since, timeoutMs })
    }
    return { disposition, events: events.slice(since) }
  }

  async function terminate() {
    if (child.pid === undefined) {
      return
    }
    const running = child.exitCode === null && child.signalCode === null
    // tool commands run in their own process groups, which a group kill misses
    const descendants = running ? await listDescendants(child.pid).catch(() => []) : []
    child.stdin.end()
    killIfRunning(-child.pid, 'SIGTERM')
    await settleWithin(exited, STOP_GRACE_MS, 'still running').catch(() => {})
    killIfRunning(-child.pid, 'SIGKILL')
    for (const pid of descendants) {
      killIfRunning(pid, 'SIGKILL')
    }
    await exited
  }

  let stopping
  return {
    pid: child.pid,
    exited,
    events,
    stderr: () => stderrTail,
    send,
    request,
    waitForEvent,
    prompt,
    stop() {
      stopping ??= terminate()
      return stopping
    }
  }
}
