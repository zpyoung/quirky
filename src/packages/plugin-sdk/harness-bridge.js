import { randomUUID } from 'node:crypto'
import { connect } from 'node:net'

const VERSIONS = [1]
const SOCKET_ENV = 'QUIRKY_HARNESS_BRIDGE'
const FRAME_BYTES = 64 * 1024
const REQUEST_TIMEOUT_MS = 5000
const OVERDUE_MS = 5000
const SHUTDOWN_WAIT_MS = 1000
const MESSAGE_START = 'before_agent_start'
/** How long Pi holds its next step for a module that is still working on the last one. A message is
 *  held this long for all modules together. */
const MODULE_WAIT_MS = 3000
const REPORT_LIMIT = 64
const ANSWER_LIMIT = 256
const RETRY_DELAYS_MS = [100, 400, 1600, 5000]
// The report itself is fine after one of these, so it is worth sending again.
const PASSING_ERRORS = new Set(['busy', 'expired', 'cancelled', 'storage-unavailable'])

export class HarnessBridgeError extends Error {
  constructor(code, message) {
    super(message ?? code)
    this.name = 'HarnessBridgeError'
    this.code = code
  }
}

export function defineHarnessModule(module) {
  return module
}

/** What outlives a reload, which runs this file again in the same process. */
function processState() {
  const key = Symbol.for('quirky.harness-bridge.v1')
  process[key] ??= { socketPath: undefined, runs: 0, reports: new Map(), answers: new Map() }
  process[key].kept ??= new Map()
  return process[key]
}

const quietly = (work) => {
  const failed = (error) => console.error('[quirky] a harness module failed:', error)
  try {
    const result = work()
    return typeof result?.then === 'function' ? Promise.resolve(result).catch(failed) : undefined
  } catch (error) {
    failed(error)
    return undefined
  }
}

const later = (work, delayMs) => {
  const timer = setTimeout(() => quietly(work), delayMs)
  timer.unref?.()
  return timer
}

/** What Pi knows about the run; a build that can't say answers null. */
const runFacts = (context) => {
  const usage = context?.getContextUsage?.()
  const whole = (value) => (Number.isFinite(value) && value >= 0 ? Math.round(value) : null)
  return {
    workspace: context?.cwd ?? '',
    windowTokens: whole(context?.model?.contextWindow ?? usage?.contextWindow),
    conversationTokens: whole(usage?.tokens ?? undefined)
  }
}

const moduleWaitEnd = () => Date.now() + MODULE_WAIT_MS

/** Resolves with `work`, or with nothing once `until` has passed. */
const waitUntil = (until, work) =>
  Promise.race([
    work,
    new Promise((resolve) => setTimeout(resolve, Math.max(0, until - Date.now())).unref?.())
  ])

class HostLink {
  constructor(modules) {
    this.state = processState()
    this.commands = new Map(modules.map(({ id }) => [id, new Map()]))
    this.connected = new Map(modules.map(({ id }) => [id, []]))
    this.turnedOff = new Map(modules.map(({ id }) => [id, []]))
    this.requests = new Map()
    this.working = new Map()
    // Undecided until Quirky answers; what happens meanwhile is kept, not lost.
    this.on = null
    this.attempts = 0
    this.stopped = false
    this.ready = new Promise((resolve) => (this.setReady = resolve))
  }

  isOn(id) {
    return this.on === null ? !this.stopped : this.on.has(id)
  }

  /** `fresh` modules hear that they are connected even if they were on before. */
  switchModules(modules, fresh) {
    const before = this.on
    this.on = new Set(modules)
    const told = []
    const tell = (listeners) => listeners?.forEach((listener) => told.push(quietly(listener)))
    for (const id of this.commands.keys()) {
      const wasOn = before === null || before.has(id)
      if (this.on.has(id)) {
        if (fresh || !wasOn) {
          tell(this.connected.get(id))
        }
      } else if (wasOn) {
        this.setStatus(`quirky:${id}`, null)
        tell(this.turnedOff.get(id))
      }
    }
    void Promise.all(told).then(this.setReady)
  }

  setStatus(key, text) {
    quietly(() => this.context?.ui.setStatus(key, text ?? undefined))
  }

  open(context, reason) {
    this.context = context
    this.reason = reason
    const socket = connect(this.state.socketPath)
    this.socket = socket
    let buffer = ''
    socket.unref?.()
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('close', () => this.closed(socket))
    socket.on('connect', () =>
      this.write({
        type: 'hello',
        versions: VERSIONS,
        modules: [...this.commands.keys()],
        sessionFile: context.sessionManager.getSessionFile() ?? 'none',
        reason
      })
    )
    socket.on('data', (chunk) => {
      buffer += String(chunk)
      const lines = buffer.split('\n')
      buffer = lines.pop()
      if (buffer.length > FRAME_BYTES * 2) {
        socket.destroy()
        return
      }
      for (const line of lines) {
        quietly(() => this.receive(JSON.parse(line)))
      }
    })
  }

  write(frame) {
    this.socket?.write(`${JSON.stringify(frame)}\n`)
  }

  send(frame) {
    this.write({ ...frame, scope: this.scope })
  }

  closed(socket) {
    if (this.socket !== socket) {
      return
    }
    this.socket = undefined
    this.scope = undefined
    for (const { fail } of this.requests.values()) {
      fail(new HarnessBridgeError('disconnected'))
    }
    for (const controller of this.working.values()) {
      controller.abort(new HarnessBridgeError('disconnected'))
    }
    const delay = RETRY_DELAYS_MS[this.attempts]
    if (this.stopped || delay === undefined) {
      return
    }
    this.attempts += 1
    later(() => !this.stopped && this.open(this.context, this.reason), delay)
  }

  receive(frame) {
    if (frame.type === 'refused') {
      // Another connection may still be closing; nothing else gets better by asking again.
      if (frame.reason !== 'already-connected') {
        this.giveUp()
      }
      return
    }
    if (frame.type === 'welcome') {
      this.scope = frame.scope
      this.attempts = 0
      for (const [id, report] of this.state.reports) {
        if (frame.modules.includes(report.module)) {
          this.sendReport(id)
        } else {
          this.state.reports.delete(id)
        }
      }
      this.switchModules(frame.modules, true)
      return
    }
    if (!this.scope || JSON.stringify(frame.scope) !== JSON.stringify(this.scope)) {
      return
    }
    if (frame.type === 'reply') {
      const waiting = this.requests.get(frame.id)
      if (frame.ok) {
        waiting?.done(frame.result)
      } else {
        waiting?.fail(new HarnessBridgeError(frame.error.code, frame.error.message))
      }
    } else if (frame.type === 'ack') {
      this.reportSettled(frame.id)
    } else if (frame.type === 'nack') {
      this.reportRefused(frame)
    } else if (frame.type === 'modules') {
      this.switchModules(frame.modules, false)
    } else if (frame.type === 'command') {
      void this.run(frame)
    } else if (frame.type === 'ask' && !this.working.has(frame.id)) {
      const answer = this.state.answers.get(frame.id)
      this.send(answer ?? this.failure(frame.id, 'unknown-command'))
    }
  }

  giveUp() {
    this.stopped = true
    this.switchModules([], false)
    this.state.reports.clear()
    this.showUnsaved()
    this.socket?.end()
  }

  /** Lets Quirky store what is still on its way, for a moment. */
  async shutdown() {
    const until = Date.now() + SHUTDOWN_WAIT_MS
    while (this.scope && this.state.reports.size > 0 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    this.stopped = true
    this.socket?.end()
  }

  request(module, name, params, { timeoutMs = REQUEST_TIMEOUT_MS, signal } = {}) {
    if (!this.scope || signal?.aborted) {
      return Promise.reject(new HarnessBridgeError(this.scope ? 'cancelled' : 'disconnected'))
    }
    const id = randomUUID()
    const { runs } = this.state
    const run = runs > 0 ? runs : null
    const frame = { type: 'request', id, run, module, name, deadlineMs: timeoutMs, params }
    if (this.isTooLarge(frame)) {
      return Promise.reject(new HarnessBridgeError('too-large'))
    }
    return new Promise((resolve, reject) => {
      const settle = (finish) => (value) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', stop)
        this.requests.delete(id)
        finish(value)
      }
      const fail = settle(reject)
      const cancel = (code) => {
        this.send({ type: 'cancel', id })
        fail(new HarnessBridgeError(code))
      }
      const stop = () => cancel('cancelled')
      const timer = later(() => cancel('expired'), timeoutMs)
      signal?.addEventListener('abort', stop)
      this.requests.set(id, { done: settle(resolve), fail })
      this.send(frame)
    })
  }

  isTooLarge(frame) {
    // The scope Quirky chose travels with every message, so leave it room.
    return Buffer.byteLength(JSON.stringify(frame)) > FRAME_BYTES - 4096
  }

  report(module, name, payload) {
    const { reports, runs } = this.state
    const report = { type: 'event', run: runs > 0 ? runs : null, module, name, payload }
    if (reports.size >= REPORT_LIMIT || this.isTooLarge(report)) {
      this.setStatus('quirky:refused', `Quirky couldn’t save a report from ${module}`)
      return
    }
    const id = randomUUID()
    reports.set(id, report)
    if (this.scope) {
      this.sendReport(id)
    }
    this.watchReports()
  }

  sendReport(id) {
    this.send({ ...this.state.reports.get(id), id })
  }

  watchReports() {
    this.overdue ??= later(() => {
      this.overdue = undefined
      this.showUnsaved()
      if (this.state.reports.size === 0) {
        return
      }
      if (this.scope) {
        for (const id of this.state.reports.keys()) {
          this.sendReport(id)
        }
      }
      if (!this.stopped) {
        this.watchReports()
      }
    }, OVERDUE_MS)
  }

  showUnsaved() {
    const { size } = this.state.reports
    if (size === 0 && !this.unsavedShown) {
      return
    }
    this.unsavedShown = size > 0
    this.setStatus(
      'quirky:unsaved',
      size > 0 ? `Quirky hasn’t saved ${size === 1 ? '1 report' : `${size} reports`} yet` : null
    )
  }

  reportSettled(id) {
    this.state.reports.delete(id)
    if (this.unsavedShown) {
      this.showUnsaved()
    }
  }

  reportRefused({ id, error }) {
    const report = this.state.reports.get(id)
    if (!report || PASSING_ERRORS.has(error.code)) {
      return
    }
    this.reportSettled(id)
    // Quirky says separately which modules are on; this report is simply no longer wanted.
    if (error.code !== 'module-off') {
      this.setStatus(
        'quirky:refused',
        `Quirky refused a report from ${report.module}: ${error.code}`
      )
    }
  }

  failure(id, code, message) {
    return { type: 'reply', id, ok: false, error: { code, ...(message ? { message } : {}) } }
  }

  async run({ id, module, name, params, deadlineMs }) {
    const known = this.state.answers.get(id)
    if (known) {
      this.send(known)
      return
    }
    if (this.working.has(id)) {
      return
    }
    const handler = this.isOn(module) ? this.commands.get(module)?.get(name) : undefined
    const controller = new AbortController()
    const timer = later(() => controller.abort(new HarnessBridgeError('expired')), deadlineMs)
    this.working.set(id, controller)
    let answer
    try {
      answer = handler
        ? { type: 'reply', id, ok: true, result: await handler(params, controller.signal) }
        : this.failure(id, 'unknown-message')
    } catch (error) {
      answer = this.failure(id, 'failed', String(error?.message ?? error).slice(0, 500))
    }
    clearTimeout(timer)
    this.working.delete(id)
    const { answers } = this.state
    answers.set(id, answer)
    if (answers.size > ANSWER_LIMIT) {
      answers.delete(answers.keys().next().value)
    }
    if (this.scope) {
      this.send(answer)
    }
  }
}

export function harnessExtension(modules) {
  return (pi) =>
    quietly(() => {
      const state = processState()
      state.socketPath ??= process.env[SOCKET_ENV]
      // Commands the agent runs have no business with the socket.
      delete process.env[SOCKET_ENV]
      if (!state.socketPath) {
        return
      }
      const link = new HostLink(modules)
      pi.on('session_start', (event, context) => {
        quietly(() => link.open(context, String(event.reason ?? 'startup')))
      })
      // Quirky only answers once Pi has started, so the first message is what waits for the modules.
      let waited = false
      let messageWaitEnd = 0
      const waitEnd = (name) => (name === MESSAGE_START ? messageWaitEnd : moduleWaitEnd())
      pi.on(MESSAGE_START, async () => {
        messageWaitEnd = moduleWaitEnd()
        if (!waited) {
          waited = true
          await waitUntil(messageWaitEnd, link.ready)
        }
      })
      pi.on('session_shutdown', () => link.shutdown())
      // Counted before any module hears of the run, and never reset, as Quirky counts them too.
      pi.on('agent_start', () => {
        state.runs += 1
      })
      for (const { id, start } of modules) {
        quietly(() =>
          start({
            on: (name, listener) =>
              pi.on(name, (event, context) => {
                if (link.isOn(id)) {
                  const work = quietly(() => listener(event, context))
                  return work && waitUntil(waitEnd(name), work)
                }
                return undefined
              }),
            runs: () => state.runs,
            toolNames: () => pi.getAllTools().map((tool) => tool.name),
            hook: (name, handler) =>
              pi.on(name, async (event, context) => {
                try {
                  if (!link.isOn(id)) {
                    return undefined
                  }
                  const answer = handler(event, runFacts(context))
                  return await (name === MESSAGE_START ? waitUntil(waitEnd(name), answer) : answer)
                } catch (error) {
                  console.error('[quirky] a harness module failed:', error)
                  return undefined
                }
              }),
            ready: () => waitUntil(moduleWaitEnd(), link.ready),
            onConnected: (listener) => link.connected.get(id).push(listener),
            onTurnedOff: (listener) => link.turnedOff.get(id).push(listener),
            onCommand: (name, run) => link.commands.get(id).set(name, run),
            request: (name, params, options) => link.request(id, name, params, options),
            report: (name, payload) => link.report(id, name, payload),
            keep: (create) => {
              if (!state.kept.has(id)) {
                state.kept.set(id, create())
              }
              return state.kept.get(id)
            },
            showStatus: (text) => {
              // An answer that arrives after the module was turned off must not bring its line back.
              if (text === null || link.isOn(id)) {
                link.setStatus(`quirky:${id}`, text)
              }
            },
            tools: pi
          })
        )
      }
    })
}
