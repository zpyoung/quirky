import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const STOP_GRACE_MS = 3000
const STDERR_LIMIT = 8000
const TRACK_INTERVAL_MS = 200
const KILL_ROUNDS = 50
const MARKER_NAME = 'PI_BOLT_PROBE_CLIENT'
// procps on Linux, where CI runs the probe, refuses the BSD spelling
const ENVIRONMENT_FLAG = process.platform === 'darwin' ? '-Eww' : 'eww'
const PROCESS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)(.*)$/

const execFileAsync = promisify(execFile)

async function listProcesses({ withEnvironment = false } = {}) {
  const columns = `pid=,ppid=,pgid=,stat=,lstart=${withEnvironment ? ',command=' : ''}`
  const { stdout } = await execFileAsync(
    '/bin/ps',
    [...(withEnvironment ? [ENVIRONMENT_FLAG] : []), '-A', '-o', columns],
    { env: { LC_ALL: 'C' }, maxBuffer: 64 * 1024 * 1024 }
  )
  return stdout.split('\n').flatMap((line) => {
    const fields = PROCESS_LINE.exec(line)
    if (!fields) {
      return []
    }
    const [, pid, ppid, pgid, state, started, command] = fields
    return { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), state, started, command }
  })
}

function killIfRunning(pid, signal) {
  try {
    process.kill(pid, signal)
  } catch {
    // already gone
  }
}

// macos reparents orphans and hides the environment of apple binaries, so record them while linked
function trackProcesses(child, marker) {
  // the start time tells a reused pid apart from the process first seen under it
  const owned = new Map()
  const isOwned = ({ pid, started }) => owned.get(pid) === started
  const isRunning = () => child.exitCode === null && child.signalCode === null
  let missedListing = false
  const noteMissedListing = () => {
    missedListing = true
  }

  function adopt(processes, isRoot) {
    let fresh
    do {
      const known = processes.filter(isOwned)
      const parents = new Set(known.map(({ pid }) => pid))
      // detached start gives pi-bolt its own session, so a group holding one of ours is all ours
      const groups = new Set(known.map(({ pgid }) => pgid))
      fresh = processes.filter(
        (entry) =>
          !isOwned(entry) && (parents.has(entry.ppid) || groups.has(entry.pgid) || isRoot(entry))
      )
      for (const { pid, started } of fresh) {
        owned.set(pid, started)
      }
    } while (fresh.length > 0)
    return processes.filter(isOwned)
  }

  async function record() {
    const processes = await listProcesses()
    adopt(processes, ({ pid }) => isRunning() && pid === child.pid)
  }

  async function watch() {
    await record().catch(() => {})
    if (isRunning()) {
      setTimeout(watch, TRACK_INTERVAL_MS)
    }
  }

  let lastLook = Promise.resolve()
  if (child.pid !== undefined) {
    watch()
    child.once('exit', () => {
      lastLook = listProcesses()
        .then((processes) => {
          // a live process under the old pid means it was reused, and so was the group id
          if (!processes.some(({ pid }) => pid === child.pid)) {
            adopt(processes, ({ pgid }) => pgid === child.pid)
          }
        })
        .catch(noteMissedListing)
    })
  }

  async function killAll() {
    await lastLook
    for (let round = 0; round < KILL_ROUNDS; round += 1) {
      const processes = await listProcesses({ withEnvironment: true })
      const running = adopt(processes, ({ command }) => command.includes(marker)).filter(
        ({ state }) => !state.startsWith('Z')
      )
      if (running.length === 0) {
        return
      }
      for (const { pid } of running) {
        killIfRunning(pid, 'SIGKILL')
      }
      await delay(20)
    }
  }

  return {
    isRunning,
    record,
    killAll,
    noteMissedListing,
    missedListing: () => missedListing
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
 * Starts `pi-bolt --mode rpc` in its own process group with only `extensionPath` loaded, or with
 * no extension at all when it is null.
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
  const marker = randomUUID()
  const child = spawn(
    command,
    [
      '--mode',
      'rpc',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-context-files',
      ...(extensionPath ? ['--extension', extensionPath] : []),
      '--session-dir',
      sessionDir,
      ...args
    ],
    {
      cwd,
      env: { ...(env ?? process.env), [MARKER_NAME]: marker },
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe']
    }
  )
  const tracker = trackProcesses(child, `${MARKER_NAME}=${marker}`)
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
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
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

  // once pi-bolt is reaped its pid can be reused, so only the tracker may signal after that
  function signalGroup(signal) {
    if (tracker.isRunning()) {
      killIfRunning(-child.pid, signal)
    }
  }

  async function terminate() {
    if (child.pid === undefined) {
      return
    }
    await tracker.record().catch(tracker.noteMissedListing)
    child.stdin.end()
    signalGroup('SIGTERM')
    await settleWithin(exited, STOP_GRACE_MS, 'still running').catch(() => {})
    signalGroup('SIGKILL')
    await exited
    // tool commands run in their own process groups, which a group kill misses
    await tracker.killAll().catch(tracker.noteMissedListing)
    if (tracker.missedListing()) {
      console.warn(
        'pi-bolt probe: processes could not be listed, so something pi-bolt started may still be running'
      )
    }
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
