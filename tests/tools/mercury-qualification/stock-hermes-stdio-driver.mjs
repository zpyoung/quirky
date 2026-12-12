import { readFileSync, existsSync, openSync, closeSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { sanitize, shapeOf } from './sanitize.mjs'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const stripAnsi = (s) =>
  s.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '')

export class Blocked extends Error {}

export async function until(cond, ms, step = 100) {
  const t0 = Date.now()
  for (;;) {
    const v = await cond()
    if (v) {
      return v
    }
    if (Date.now() - t0 > ms) {
      return null
    }
    await sleep(step)
  }
}

export async function shutdown(handle, graceful) {
  if (!handle.exit) {
    if (graceful) {
      handle.child.stdin.end()
    } else {
      handle.kill('SIGTERM')
    }
    const done = await Promise.race([
      handle.exited.then(() => true),
      sleep(graceful ? 20_000 : 5_000).then(() => false)
    ])
    if (!done) {
      handle.kill('SIGTERM')
      if (!(await Promise.race([handle.exited.then(() => true), sleep(5_000).then(() => false)]))) {
        handle.kill('SIGKILL')
      }
    }
  }
  handle.kill('SIGKILL')
}

export const tail = (path, n = 1500) =>
  existsSync(path) ? stripAnsi(readFileSync(path, 'utf8')).slice(-n) : ''

/**
 * Binds the stock Hermes checkout, id labelling and fixture recording to the stdio gateway driver.
 * `note(key, entry)` records the first fixture seen for a key.
 */
export function createStdioGatewayDriver({ python, src, ids, note }) {
  function hermesEnv(root) {
    return {
      HOME: join(root, 'home'),
      HERMES_HOME: join(root, 'hermes'),
      TMPDIR: `${join(root, 'tmp')}/`,
      PATH: `${dirname(python)}:/usr/bin:/bin`,
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      LANG: 'en_US.UTF-8',
      PYTHONUNBUFFERED: '1',
      // the process cwd is the workspace, so tui_gateway must resolve from the checkout
      PYTHONPATH: src
    }
  }

  function openChild(args, env, cwd, errPath) {
    const errFd = openSync(errPath, 'a')
    const child = spawn(python, args, { cwd, env, stdio: ['pipe', 'pipe', errFd], detached: true })
    closeSync(errFd)
    const handle = { child, exit: null }
    handle.exited = new Promise((r) =>
      child.once('exit', (code, signal) => {
        handle.exit = { code, signal }
        r()
      })
    )
    child.once('error', (e) => {
      handle.exit = { error: e.code }
    })
    child.stdin.on('error', () => {})
    handle.kill = (sig) => {
      try {
        process.kill(-child.pid, sig)
      } catch {
        /* group already gone */
      }
    }
    return handle
  }

  class StdioGateway {
    constructor(ctx, name = 'tui') {
      this.ctx = ctx
      this.errPath = join(ctx.root, 'logs', `${name}.err`)
      this.events = []
      this.serverRequests = []
      this.pending = new Map()
      this.seq = 0
      this.decide = () => 'once'
    }

    async start() {
      const { root, workspace } = this.ctx
      this.proc = openChild(['-m', 'tui_gateway.entry'], hermesEnv(root), workspace, this.errPath)
      createInterface({ input: this.proc.child.stdout }).on('line', (line) => this.onLine(line))
      const t0 = performance.now()
      const ready = await this.waitEvent((e) => e.type === 'gateway.ready', 180_000)
      if (!ready) {
        throw new Blocked(
          `gateway.ready not seen (exit ${JSON.stringify(this.proc.exit)}): ${tail(this.errPath)}`
        )
      }
      this.readyMs = Math.round(performance.now() - t0)
      this.ready = ready
      return this
    }

    onLine(line) {
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.method === 'event') {
        const e = { ...msg.params, at: Date.now() }
        this.events.push(e)
        note(`event.${e.type}`, {
          event: e.type,
          payload: sanitize(e.payload, ids),
          payload_shape: shapeOf(e.payload)
        })
      } else if (msg.method && msg.id !== undefined) {
        this.answer(msg)
      } else if (this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg)
        this.pending.delete(msg.id)
      }
    }

    answer(frame) {
      this.serverRequests.push({ method: frame.method, params: frame.params })
      note(`server_request.${frame.method}`, {
        method: frame.method,
        params: sanitize(frame.params, ids),
        params_shape: shapeOf(frame.params)
      })
      if (frame.method === 'approval') {
        this.send({ jsonrpc: '2.0', id: frame.id, result: { choice: this.decide(frame.params) } })
      } else {
        this.send({
          jsonrpc: '2.0',
          id: frame.id,
          error: { code: -32601, message: 'unsupported by qualification client' }
        })
      }
    }

    send(obj) {
      this.proc.child.stdin.write(`${JSON.stringify(obj)}\n`)
    }

    call(method, params = {}, timeoutMs = 60_000) {
      const id = ++this.seq
      return new Promise((resolveReply) => {
        const timer = setTimeout(() => {
          this.pending.delete(id)
          resolveReply({
            error: { code: 'timeout', message: `${method} timed out after ${timeoutMs} ms` }
          })
        }, timeoutMs)
        this.pending.set(id, (msg) => {
          clearTimeout(timer)
          const key = msg.error ? `${method}.error.${msg.error.code}` : method
          note(key, {
            method,
            params: sanitize(params, ids),
            ...(msg.error
              ? { error: sanitize(msg.error, ids) }
              : { result_shape: shapeOf(msg.result), result: sanitize(msg.result, ids) })
          })
          resolveReply(msg)
        })
        this.send({ jsonrpc: '2.0', id, method, params })
      })
    }

    async request(method, params, timeoutMs) {
      const reply = await this.call(method, params, timeoutMs)
      if (reply.error) {
        throw new Error(`${method} failed: ${JSON.stringify(reply.error)}`)
      }
      return reply.result
    }

    waitEvent(pred, ms, from = 0) {
      return until(() => this.events.slice(from).find(pred), ms, 50)
    }

    async createSession(title) {
      const r = await this.request('session.create', {
        cwd: this.ctx.workspace,
        cwd_explicit: true,
        title
      })
      return { sid: r.session_id, stored: r.stored_session_id, result: r }
    }

    async turn(sid, text, { decide, timeoutMs = 90_000 } = {}) {
      const from = this.events.length
      const reqFrom = this.serverRequests.length
      if (decide) {
        this.decide = decide
      }
      try {
        const reply = await this.call('prompt.submit', { session_id: sid, text })
        if (reply.error) {
          return { error: reply.error, text: null, approvals: [] }
        }
        const done = await this.waitEvent(
          (e) => e.session_id === sid && (e.type === 'message.complete' || e.type === 'error'),
          timeoutMs,
          from
        )
        const approvals = this.serverRequests.slice(reqFrom).filter((r) => r.method === 'approval')
        if (!done) {
          return { reply: reply.result, text: null, status: 'timeout', approvals }
        }
        const p = done.payload ?? {}
        return {
          reply: reply.result,
          text: done.type === 'error' ? null : String(p.text ?? ''),
          status: done.type === 'error' ? 'error' : (p.status ?? 'complete'),
          error: done.type === 'error' ? p.message : undefined,
          approvals
        }
      } finally {
        this.decide = () => 'once'
      }
    }

    async stop(graceful = true) {
      if (this.proc) {
        await shutdown(this.proc, graceful)
      }
    }
  }

  return { StdioGateway, openChild, hermesEnv }
}
