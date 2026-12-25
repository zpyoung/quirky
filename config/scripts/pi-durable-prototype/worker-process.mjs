import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const WORKER = fileURLToPath(new URL('./durable-worker.mjs', import.meta.url))
const DEFAULT_WAIT_MS = 20_000

export class WorkerExitedError extends Error {
  constructor() {
    super('The worker exited before it answered')
    this.name = 'WorkerExitedError'
  }
}

/** For work that a kill is meant to cut short; any other failure still counts. */
export function ignoreWorkerExit(error) {
  if (!(error instanceof WorkerExitedError)) {
    throw error
  }
}

/** Starts one real worker process; `kill()` sends SIGKILL and waits for the exit. */
export function startWorker(directory, options = {}, entry = WORKER) {
  const child = spawn(process.execPath, [entry, JSON.stringify({ directory, ...options })], {
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const events = []
  const waiting = new Set()
  const requests = new Map()
  let stderr = ''
  let nextId = 1
  let isAlive = true
  child.stderr.on('data', (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-4_000)
  })
  child.stdin.on('error', () => {})
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      isAlive = false
      for (const { reject } of [...requests.values(), ...waiting]) {
        reject(new WorkerExitedError())
      }
      requests.clear()
      waiting.clear()
      resolve({ code, signal })
    })
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.id !== undefined) {
      requests.get(message.id)?.resolve(message)
      requests.delete(message.id)
      return
    }
    events.push(message)
    for (const waiter of waiting) {
      if (waiter.matches(message)) {
        waiting.delete(waiter)
        waiter.resolve(message)
      }
    }
  })
  const event = (matches) => {
    const seen = events.find(matches)
    return seen
      ? Promise.resolve(seen)
      : new Promise((resolve, reject) => {
          waiting.add({ matches, resolve, reject })
        })
  }
  const bounded = async (promise, what) => {
    let timer
    const expired = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${what}. ${stderr}`)),
        DEFAULT_WAIT_MS
      )
    })
    try {
      return await Promise.race([promise, expired])
    } finally {
      clearTimeout(timer)
    }
  }
  const request = (op, params = {}) => {
    if (!isAlive) {
      return Promise.reject(new WorkerExitedError())
    }
    const id = nextId++
    const answered = new Promise((resolve, reject) => {
      requests.set(id, { resolve, reject })
    })
    child.stdin.write(`${JSON.stringify({ id, op, ...params })}\n`)
    return bounded(answered, op)
  }
  return {
    pid: child.pid,
    exited,
    request,
    started: () =>
      bounded(
        event(({ event: name }) => ['ready', 'refused', 'failed'].includes(name)),
        'the worker to start'
      ),
    held: (point) =>
      bounded(
        event((message) => message.event === 'held' && message.point === point),
        `the worker to reach ${point}`
      ),
    /** Repeats a read until it satisfies `check`; the state is only ever read, never pushed. */
    async until(check, what) {
      const deadline = Date.now() + DEFAULT_WAIT_MS
      while (Date.now() < deadline) {
        const { result } = await request('state')
        if (check(result)) {
          return result
        }
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
      throw new Error(`Timed out waiting for ${what}`)
    },
    signal: (name) => child.kill(name),
    kill() {
      child.kill('SIGKILL')
      return exited
    }
  }
}
