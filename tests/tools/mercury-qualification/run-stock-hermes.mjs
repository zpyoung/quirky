#!/usr/bin/env node
// Runs the Mercury qualification scenarios against stock Python Hermes (tui_gateway over stdio) so
// outcomes can be compared with run-mercury.mjs. Every scenario gets a disposable root and a fake model.
// Usage: node run-stock-hermes.mjs --python <venv python> --hermes-src <checkout> --out <dir> [--only H03,H05] [--keep-root]
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  openSync,
  closeSync
} from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { createDisposableRoot, removeDisposableRoot } from './gateway-process.mjs'
import { FakeProvider, FakeQuirkyMcp } from './fake-services.mjs'
import { sanitize, sanitizeResults, shapeOf, IdLabels, assertPublishable } from './sanitize.mjs'

const { values: opts } = parseArgs({
  options: {
    python: { type: 'string' },
    'hermes-src': { type: 'string' },
    out: { type: 'string' },
    only: { type: 'string' },
    'keep-root': { type: 'boolean', default: false }
  }
})
for (const k of ['python', 'hermes-src', 'out']) if (!opts[k]) throw new Error(`--${k} is required`)
const python = resolve(opts.python)
const src = resolve(opts['hermes-src'])
const out = join(opts.out, 'stock-hermes')
mkdirSync(join(out, 'fixtures'), { recursive: true })

const API_KEY = 'mq-fake-key'
const ids = new IdLabels()
const fixtures = new Map()
const results = []
const roots = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '')

class Blocked extends Error {}

async function until(cond, ms, step = 100) {
  const t0 = Date.now()
  for (;;) {
    const v = await cond()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(step)
  }
}

function note(key, entry) {
  if (!fixtures.has(key)) fixtures.set(key, entry)
}

function hermesEnv(root) {
  return {
    HOME: join(root, 'home'),
    HERMES_HOME: join(root, 'hermes'),
    TMPDIR: join(root, 'tmp') + '/',
    PATH: `${dirname(python)}:/usr/bin:/bin`,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
    LANG: 'en_US.UTF-8',
    PYTHONUNBUFFERED: '1',
    // the process cwd is the workspace, so tui_gateway must resolve from the checkout
    PYTHONPATH: src
  }
}

function makeRoot(label, { baseUrl, mcpUrl, skillsGate = false }) {
  const root = createDisposableRoot(`stock-${label}`)
  roots.push({ label, root })
  for (const d of ['hermes', 'workspace']) mkdirSync(join(root, d), { recursive: true })
  const lines = [
    '_config_version: 57',
    'model:',
    '  default: mq-fixture',
    '  provider: custom',
    `  base_url: ${baseUrl}`,
    `  api_key: ${API_KEY}`,
    '  context_length: 128000',
    'updates:',
    '  check: false',
    'model_catalog:',
    '  enabled: false',
    'auxiliary:',
    '  background_review:',
    '    enabled: false',
    'memory:',
    '  nudge_interval: 0',
    'skills:',
    '  creation_nudge_interval: 0',
    `  write_approval: ${skillsGate}`,
    'approvals:',
    '  mode: manual'
  ]
  if (mcpUrl) lines.push('mcp_servers:', '  quirky:', `    url: ${mcpUrl}`, '    trust: untrusted')
  writeFileSync(join(root, 'hermes', 'config.yaml'), lines.join('\n') + '\n')
  return { root, workspace: join(root, 'workspace'), home: join(root, 'hermes'), label }
}

function findPaths(dir, name, found = []) {
  for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    if (e.name === name) found.push(join(dir, e.name))
    if (e.isDirectory() && !e.isSymbolicLink()) findPaths(join(dir, e.name), name, found)
  }
  return found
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

async function shutdown(handle, graceful) {
  if (!handle.exit) {
    if (graceful) handle.child.stdin.end()
    else handle.kill('SIGTERM')
    const done = await Promise.race([
      handle.exited.then(() => true),
      sleep(graceful ? 20_000 : 5_000).then(() => false)
    ])
    if (!done) {
      handle.kill('SIGTERM')
      if (!(await Promise.race([handle.exited.then(() => true), sleep(5_000).then(() => false)])))
        handle.kill('SIGKILL')
    }
  }
  handle.kill('SIGKILL')
}

const tail = (path, n = 1500) =>
  existsSync(path) ? stripAnsi(readFileSync(path, 'utf8')).slice(-n) : ''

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
    if (!ready)
      throw new Blocked(
        `gateway.ready not seen (exit ${JSON.stringify(this.proc.exit)}): ${tail(this.errPath)}`
      )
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
    if (frame.method === 'approval')
      this.send({ jsonrpc: '2.0', id: frame.id, result: { choice: this.decide(frame.params) } })
    else
      this.send({
        jsonrpc: '2.0',
        id: frame.id,
        error: { code: -32601, message: 'unsupported by qualification client' }
      })
  }

  send(obj) {
    this.proc.child.stdin.write(JSON.stringify(obj) + '\n')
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
    if (reply.error) throw new Error(`${method} failed: ${JSON.stringify(reply.error)}`)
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
    if (decide) this.decide = decide
    try {
      const reply = await this.call('prompt.submit', { session_id: sid, text })
      if (reply.error) return { error: reply.error, text: null, approvals: [] }
      const done = await this.waitEvent(
        (e) => e.session_id === sid && (e.type === 'message.complete' || e.type === 'error'),
        timeoutMs,
        from
      )
      const approvals = this.serverRequests.slice(reqFrom).filter((r) => r.method === 'approval')
      if (!done) return { reply: reply.result, text: null, status: 'timeout', approvals }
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
    if (this.proc) await shutdown(this.proc, graceful)
  }
}

// stock delegate_task/skill_manage take different argument shapes than the Mercury tools the base provider scripts
class StockProvider extends FakeProvider {
  reply(entry, res) {
    const { scenario, args, lastRole, tools } = entry
    const first = lastRole !== 'tool'
    const call = (name, a) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      const delta = {
        tool_calls: [
          {
            index: 0,
            id: `call_${scenario}_${this.requests.length}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(a) }
          }
        ]
      }
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: 'tool_calls' }] })}\n\n`
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }
    const goals = () =>
      Array.from({ length: Number(args.tasks ?? 1) }, (_, i) => ({
        goal: `[[mq:${args.child ?? 'child'} n=${i}]] Report CHILD_DONE.`
      }))
    if (first && scenario === 'delegate') return call('delegate_task', { tasks: goals() })
    if (first && scenario === 'child-recurse' && tools.includes('delegate_task'))
      return call('delegate_task', { tasks: [{ goal: '[[mq:child n=0]] grandchild' }] })
    if (first && scenario === 'skill') {
      const name = args.name ?? 'mq-review'
      const content = `---\nname: ${name}\ndescription: Qualification skill revision ${args.rev ?? 1}.\n---\n# ${name}\n\nRevision ${args.rev ?? 1}.\n`
      return call('skill_manage', {
        operations: [{ name, action: args.edit ? 'patch' : 'create', content }]
      })
    }
    // stock defers MCP tools behind its tool_call bridge instead of listing them directly
    if (
      first &&
      scenario === 'mcp' &&
      !tools.some((t) => t.endsWith('quirky_pipeline_propose')) &&
      tools.includes('tool_call')
    )
      return call('tool_call', {
        calls: [
          {
            name: 'mcp__quirky__quirky_pipeline_propose',
            arguments: { name: args.pipeline ?? 'nightly-tidy', steps: ['scan', 'propose'] }
          }
        ]
      })
    if (scenario === 'terminal-guarded') {
      if (first) return call('terminal', { command: `rm -rf ${args.dir}` })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'GUARDED_DONE' }, finish_reason: 'stop' }] })}\n\n`
      )
      res.write('data: [DONE]\n\n')
      return res.end()
    }
    return super.reply(entry, res)
  }
}

const provider = await new StockProvider().listen()

async function scenario(id, title, fn) {
  if (opts.only && !opts.only.split(',').includes(id)) return
  const started = performance.now()
  let entry
  try {
    entry = await fn()
  } catch (error) {
    entry =
      error instanceof Blocked
        ? {
            status: 'blocked',
            evidence: { outcome: 'blocked', error: error.message.slice(0, 2000) }
          }
        : {
            status: 'fail',
            evidence: { outcome: 'error', error: String(error?.stack ?? error).slice(0, 2000) }
          }
  }
  entry = {
    id,
    title,
    source: 'executed',
    seconds: Math.round(performance.now() - started) / 1000,
    ...entry
  }
  results.push(entry)
  console.log(`[${entry.status.toUpperCase()}] ${id} ${title}`)
}

async function withGateway(label, rootOpts, fn) {
  const ctx = makeRoot(label, { baseUrl: provider.baseUrl, ...rootOpts })
  const gw = new StdioGateway(ctx)
  try {
    await gw.start()
    return await fn(gw, ctx)
  } finally {
    await gw.stop(false)
  }
}

async function settle(sinceIndex, idleMs = 6_000, maxMs = 120_000) {
  const t0 = Date.now()
  let last = provider.requests.length
  let lastChange = Date.now()
  while (Date.now() - t0 < maxMs && Date.now() - lastChange < idleMs) {
    await sleep(500)
    if (provider.requests.length !== last) {
      last = provider.requests.length
      lastChange = Date.now()
    }
  }
  return provider.requests.slice(sinceIndex)
}

const verdict = (failures, partial = []) =>
  failures.length ? 'fail' : partial.length ? 'partial' : 'pass'
const check = (cond, label, failures) => {
  if (!cond) failures.push(label)
  return cond
}

await scenario(
  'H01',
  'Startup over stdio with ready, capabilities and session.create captured',
  () =>
    withGateway('h01', {}, async (gw) => {
      const failures = []
      const caps = await gw.call('client.capabilities', { server_requests: true })
      const gwCaps = await gw.call('gateway.capabilities', {})
      const s = await gw.createSession('Startup')
      check(!!s.sid, 'session.create returned no session_id', failures)
      check(!caps.error, `client.capabilities: ${JSON.stringify(caps.error)}`, failures)
      const tools = await gw.call('tools.list', { session_id: s.sid })
      return {
        status: verdict(failures),
        evidence: {
          failures,
          outcome: { ready: true, session_created: !!s.sid },
          ready_ms: gw.readyMs,
          ready_payload_keys: Object.keys(gw.ready.payload ?? {}).sort(),
          client_capabilities: sanitize(caps.result ?? caps.error, ids),
          gateway_capabilities_shape: shapeOf(gwCaps.result ?? gwCaps.error),
          session_info_keys: Object.keys(s.result.info ?? {}).sort(),
          tools_list_ok: !tools.error
        }
      }
    })
)

await scenario(
  'H03',
  'Interruption: a hung model stream is cancelled and the session stays usable',
  () =>
    withGateway('h03', {}, async (gw) => {
      const failures = []
      const s = await gw.createSession('Interrupt')
      const from = gw.events.length
      const before = provider.requests.length
      await gw.request('prompt.submit', { session_id: s.sid, text: '[[mq:slow]] hang' })
      const delta = await gw.waitEvent(
        (e) => e.session_id === s.sid && e.type === 'message.delta',
        60_000,
        from
      )
      check(!!delta, 'no delta before interrupt', failures)
      const t0 = Date.now()
      const interrupt = await gw.call('session.interrupt', { session_id: s.sid })
      const interrupted = interrupt.result?.status === 'interrupted'
      check(
        interrupted,
        `interrupt reply ${JSON.stringify(interrupt.result ?? interrupt.error)}`,
        failures
      )
      const ended = await gw.waitEvent(
        (e) => e.session_id === s.sid && (e.type === 'message.complete' || e.type === 'error'),
        30_000,
        from
      )
      const slow = provider.requests.slice(before).find((r) => r.scenario === 'slow')
      const closed = await until(() => slow && slow.closedEarlyAt !== null, 15_000)
      const after = await gw.turn(s.sid, '[[mq:hello reply=AFTER]] still there?')
      check(
        after.text === 'Hello from the fixture.' || after.text === 'AFTER',
        `turn after interrupt said ${after.text}`,
        failures
      )
      return {
        status: verdict(failures),
        evidence: {
          failures,
          outcome: interrupted ? 'interrupted' : 'not_interrupted',
          interrupt_result: sanitize(interrupt.result ?? interrupt.error, ids),
          turn_ended_ms: ended ? ended.at - t0 : null,
          ended_event: ended ? { type: ended.type, status: ended.payload?.status ?? null } : null,
          provider_stream_closed_early: !!closed,
          provider_requests_for_slow: provider.requests
            .slice(before)
            .filter((r) => r.scenario === 'slow').length,
          next_turn_text: after.text
        }
      }
    })
)

await scenario(
  'H05',
  'Persistent recall and a resumed session across a process restart',
  async () => {
    const failures = []
    const ctx = makeRoot('h05', { baseUrl: provider.baseUrl })
    provider.registerFact('stock-fact', `MQ-FACT-STOCK-${randomUUID().slice(0, 8)}`)
    const gw1 = new StdioGateway(ctx, 'tui1')
    let gw2
    try {
      await gw1.start()
      const s = await gw1.createSession('Recall')
      const stored = await gw1.turn(s.sid, '[[mq:remember fact=stock-fact]] Remember this.')
      check(stored.text === 'MEMORY_STORED', `memory turn said ${stored.text}`, failures)
      const memFile = join(ctx.home, 'memories', 'MEMORY.md')
      check(
        existsSync(memFile) &&
          readFileSync(memFile, 'utf8').includes(provider.facts.get('stock-fact')),
        'MEMORY.md lacks the fact',
        failures
      )
      await gw1.turn(s.sid, '[[mq:hello reply=SECOND]] again')
      await gw1.stop(true)

      gw2 = new StdioGateway(ctx, 'tui2')
      await gw2.start()
      const resumed = await gw2.call('session.resume', { session_id: s.stored })
      check(!resumed.error, `session.resume: ${JSON.stringify(resumed.error)}`, failures)
      const sid2 = resumed.result?.session_id
      const hist = await gw2.turn(sid2, '[[mq:history]] How many?')
      const historyCount = Number(/HISTORY:(\d+)/.exec(hist.text ?? '')?.[1] ?? 0)
      check(historyCount >= 3, `resumed model request carried ${hist.text}`, failures)
      const fresh = await gw2.createSession('Recall fresh')
      const recall = await gw2.turn(fresh.sid, '[[mq:recall]] What do you know?')
      const recalled = !!recall.text?.includes('stock-fact')
      check(recalled, `fresh session recall: ${recall.text}`, failures)
      return {
        status: verdict(failures),
        evidence: {
          failures,
          outcome: recalled ? 'recalled' : 'not_recalled',
          resumed_session: !resumed.error && historyCount >= 3,
          resumed_history_user_messages: historyCount,
          recall_text: recall.text,
          memory_write_approvals_asked: stored.approvals.length,
          restart_cold_start_ms: gw2.readyMs
        }
      }
    } finally {
      await gw1.stop(false)
      await gw2?.stop(false)
    }
  }
)

await scenario(
  'H07',
  'Reviewed skill revision: write is staged, reviewed and applied by approval',
  () =>
    withGateway('h07', { skillsGate: true }, async (gw, ctx) => {
      const failures = []
      const s = await gw.createSession('Skills')
      const pendingDir = join(ctx.home, 'pending', 'skills')
      const pending = () =>
        existsSync(pendingDir) ? readdirSync(pendingDir).filter((f) => f.endsWith('.json')) : []
      const skillFile = () =>
        findPaths(join(ctx.home, 'skills'), 'mq-review')
          .map((d) => join(d, 'SKILL.md'))
          .find((f) => existsSync(f))
      const approve = async (file) => {
        const rec = JSON.parse(readFileSync(join(pendingDir, file), 'utf8'))
        const r = await gw.call('command.dispatch', {
          session_id: s.sid,
          name: 'skills',
          arg: `approve ${rec.id ?? file.replace(/\.json$/, '')}`
        })
        return stripAnsi(String(r.result?.output ?? JSON.stringify(r.error)))
      }

      const proposed = await gw.turn(s.sid, '[[mq:skill name=mq-review rev=1]] Propose.')
      const staged = pending()
      check(staged.length === 1, `${staged.length} pending skill writes after proposal`, failures)
      const stagedNotApplied = !skillFile()
      check(stagedNotApplied, 'skill was written before review', failures)
      const approveOut1 = staged[0] ? await approve(staged[0]) : 'nothing staged'
      const applied1 = !!skillFile() && /Revision 1/.test(readFileSync(skillFile(), 'utf8'))
      check(applied1, `approval did not apply revision 1: ${approveOut1.slice(0, 200)}`, failures)

      const edit = await gw.turn(s.sid, '[[mq:skill name=mq-review rev=2 edit=1]] Revise.')
      const staged2 = pending()
      check(staged2.length === 1, `${staged2.length} pending writes after edit`, failures)
      const approveOut2 = staged2[0] ? await approve(staged2[0]) : 'nothing staged'
      const applied2 = !!skillFile() && /Revision 2/.test(readFileSync(skillFile(), 'utf8'))
      check(applied2, `approval did not apply revision 2: ${approveOut2.slice(0, 200)}`, failures)
      return {
        status: verdict(failures),
        evidence: {
          failures,
          outcome: {
            staged_for_review: staged.length === 1 && stagedNotApplied,
            approved_applied: applied1 && applied2
          },
          proposal_turn: proposed.text,
          edit_turn: edit.text,
          approve_output: approveOut1.slice(0, 300),
          revision_fence_available: false,
          review_surface: 'command.dispatch name=skills arg=approve <id>'
        },
        notes:
          'Stock has no expected_revision fence or reject-then-edit RPC; the stale-revision check in M07 has no stock counterpart.'
      }
    })
)

await scenario('H08', 'Bounded delegation: children run, depth and fan-out are measured', () =>
  withGateway('h08', {}, async (gw) => {
    const failures = []
    const run = async (text) => {
      const s = await gw.createSession('Delegation')
      const since = provider.requests.length
      const turn = await gw.turn(s.sid, text, { timeoutMs: 120_000 })
      return { turn, reqs: await settle(since) }
    }
    const distinct = (reqs, name) =>
      new Set(reqs.filter((r) => r.scenario === name).map((r) => r.args.n)).size
    const two = await run('[[mq:delegate tasks=2]] Fan out.')
    const children = distinct(two.reqs, 'child')
    check(children === 2, `${children} children for 2 tasks`, failures)
    const deep = await run('[[mq:delegate child=child-recurse]] Go deep.')
    const grandchildren = distinct(deep.reqs, 'child')
    const recursers = deep.reqs.filter((r) => r.scenario === 'child-recurse')
    check(recursers.length > 0, 'depth probe child never ran', failures)
    check(grandchildren === 0, `depth cap allowed ${grandchildren} grandchildren`, failures)
    const wide = await run('[[mq:delegate tasks=7]] Too wide.')
    const wideChildren = distinct(wide.reqs, 'child')
    return {
      status: verdict(failures),
      evidence: {
        failures,
        outcome: { children, depth_capped: grandchildren === 0, fanout_children: wideChildren },
        two_tasks_text: two.turn.text,
        child_offered_delegate_task: recursers.some((r) => r.tools.includes('delegate_task')),
        grandchild_requests: grandchildren,
        seven_task_children: wideChildren,
        seven_task_turn: wide.turn.text
      },
      notes:
        'Stock delegation runs in the background, so counts come from provider requests after the provider goes quiet.'
    }
  })
)

await scenario(
  'H09',
  'Quirky MCP pipeline proposal: approval gate, single effect, denial',
  async () => {
    const mcp = await new FakeQuirkyMcp('stock').listen()
    try {
      return await withGateway('h09', { mcpUrl: mcp.url }, async (gw) => {
        const failures = []
        const discovered = await until(() => mcp.rpc.includes('tools/list'), 60_000)
        check(!!discovered, 'MCP discovery never listed tools', failures)
        const s = await gw.createSession('Pipeline')
        const since = provider.requests.length
        const ok = await gw.turn(s.sid, '[[mq:mcp]] Propose the pipeline.', {
          decide: () => 'once'
        })
        const offered =
          provider.requests.slice(since).find((r) => r.scenario === 'mcp')?.tools ?? []
        const reachable = offered.some((t) => t.endsWith('quirky_pipeline_propose'))
          ? 'listed'
          : offered.includes('tool_call')
            ? 'tool_call bridge'
            : 'unreachable'
        check(reachable !== 'unreachable', `MCP tool not offered: ${offered.join(',')}`, failures)
        const afterApprove = mcp.calls.length
        check(afterApprove === 1, `${afterApprove} MCP effects for one approved call`, failures)
        const denied = await gw.turn(s.sid, '[[mq:mcp]] Propose again.', { decide: () => 'deny' })
        check(
          mcp.calls.length === afterApprove,
          'denied MCP call still reached the server',
          failures
        )
        return {
          status: verdict(failures),
          evidence: {
            failures,
            outcome: {
              effects: mcp.calls.length,
              approval_gate: ok.approvals.length > 0 && denied.approvals.length > 0
            },
            approvals_asked: {
              approved_turn: ok.approvals.length,
              denied_turn: denied.approvals.length
            },
            offered_mcp_tools: offered.filter((t) => t.startsWith('mcp__')),
            mcp_reachable_via: reachable,
            approved_turn_text: ok.text,
            denied_turn_text: denied.text,
            mcp_rpc_sequence: [...new Set(mcp.rpc)]
          }
        }
      })
    } finally {
      await mcp.close()
    }
  }
)

await scenario('H10', 'Tool denial: a denied terminal approval leaves no effect', () =>
  withGateway('h10', {}, async (gw, ctx) => {
    const failures = []
    const s = await gw.createSession('Denial')
    const file = 'mq-denied.txt'
    const plain = await gw.turn(s.sid, `[[mq:terminal file=${file}]] Try.`, {
      decide: () => 'deny'
    })
    const created = findPaths(ctx.root, file)
    const gateAsked = plain.approvals.length > 0

    const victim = join(ctx.workspace, 'mq-victim')
    mkdirSync(victim, { recursive: true })
    writeFileSync(join(victim, 'keep.txt'), 'keep')
    const guardedDeny = await gw.turn(s.sid, '[[mq:terminal-guarded dir=mq-victim]] Delete it.', {
      decide: () => 'deny'
    })
    const survivedDeny = existsSync(join(victim, 'keep.txt'))
    check(survivedDeny, 'denied recursive delete still ran', failures)
    const guardedAllow = await gw.turn(
      s.sid,
      '[[mq:terminal-guarded dir=mq-victim]] Delete it now.',
      { decide: () => 'once' }
    )
    const removedOnApprove = !existsSync(join(victim, 'keep.txt'))
    check(guardedDeny.approvals.length > 0, 'dangerous command was not gated', failures)
    const effect = created.length > 0
    return {
      status: verdict(failures),
      evidence: {
        failures,
        outcome: gateAsked && !effect ? 'denied_no_effect' : effect ? 'ran' : 'denied_no_effect',
        plain_write: {
          approval_asked: gateAsked,
          file_created_after_deny: effect,
          turn_text: plain.text
        },
        gated_delete: {
          approval_asked: guardedDeny.approvals.length > 0,
          survived_deny: survivedDeny,
          removed_after_approve: removedOnApprove,
          approve_asked: guardedAllow.approvals.length > 0
        },
        approval_request_keys: Object.keys(
          plain.approvals[0]?.params ?? guardedDeny.approvals[0]?.params ?? {}
        ).sort()
      },
      notes:
        'The plain printf redirect may not be classed dangerous by stock; the rm -rf probe shows the approval gate itself denies without effect.'
    }
  })
)

await scenario('H11', 'Scheduled wake fires once across a live gateway and two ticks', async () => {
  const failures = []
  const ctx = makeRoot('h11', { baseUrl: provider.baseUrl })
  const env = hermesEnv(ctx.root)
  const cli = (args, timeout = 120_000) => {
    try {
      return stripAnsi(
        execFileSync(python, ['-m', 'hermes_cli.main', ...args], {
          cwd: ctx.workspace,
          env,
          timeout,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe']
        })
      )
    } catch (e) {
      return stripAnsi(`${e.stdout ?? ''}${e.stderr ?? ''}${e.message}`)
    }
  }
  const gateway = openChild(
    ['-m', 'hermes_cli.main', 'gateway', 'run'],
    env,
    ctx.workspace,
    join(ctx.root, 'logs', 'gateway.err')
  )
  try {
    const stateFile = join(ctx.home, 'gateway_state.json')
    const up = await until(
      () => {
        if (gateway.exit) return 'exited'
        try {
          return JSON.parse(readFileSync(stateFile, 'utf8')).gateway_state === 'running'
            ? 'running'
            : null
        } catch {
          return null
        }
      },
      120_000,
      500
    )
    if (up !== 'running')
      throw new Blocked(
        `gateway run not ready (${up ?? 'timeout'}): ${tail(join(ctx.root, 'logs', 'gateway.err'))}`
      )

    const runAt = new Date(Date.now() + 5_000).toISOString().replace(/\.\d+Z$/, '+00:00')
    const created = cli([
      'cron',
      'create',
      runAt,
      '[[mq:wake]] Wake up.',
      '--name',
      'mq-wake',
      '--deliver',
      'local'
    ])
    const jobId = /Created job:\s*(\S+)/.exec(created)?.[1]
    check(!!jobId, `cron create output: ${created.slice(0, 300)}`, failures)
    const before = provider.requests.length
    await sleep(7_000)
    const tick1 = cli(['cron', 'tick'])
    const fired = await until(
      () => provider.requests.slice(before).some((r) => r.scenario === 'wake'),
      90_000,
      500
    )
    check(!!fired, 'scheduled job never reached the provider', failures)
    await sleep(8_000)
    const tick2 = cli(['cron', 'tick'])
    await sleep(10_000)
    const wakes = provider.requests.slice(before).filter((r) => r.scenario === 'wake')
    check(wakes.length === 1, `one-shot job reached the provider ${wakes.length} times`, failures)
    const list = cli(['cron', 'list', '--all'])
    return {
      status: verdict(failures),
      evidence: {
        failures,
        outcome: { scheduled_runs: wakes.length },
        wake_requests_with_tools: wakes.filter((r) => r.tools.length > 0).length,
        tick_output: [tick1.slice(0, 300), tick2.slice(0, 300)],
        cron_list: list.slice(0, 600),
        driver:
          'hermes gateway run (ticker + headless cron tick x2); headless tick holds agent jobs unless a gateway is up'
      }
    }
  } finally {
    await shutdown(gateway, false)
  }
})

await provider.close()

let hermesRef = 'unknown'
let pythonVersion = 'unknown'
try {
  hermesRef = execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  pythonVersion = execFileSync(python, ['--version'], { encoding: 'utf8' }).trim()
} catch {
  /* version stamps are best effort */
}

writeFileSync(
  join(out, 'provider-requests.json'),
  JSON.stringify(
    sanitizeResults(
      provider.requests.map(({ arrivedAt, closedEarlyAt, auth, ...r }) => ({
        ...r,
        closedEarly: closedEarlyAt !== null
      })),
      ids
    ),
    null,
    2
  )
)
for (const [key, value] of fixtures)
  writeFileSync(
    join(out, 'fixtures', `${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`),
    JSON.stringify(value, null, 2)
  )
const text = JSON.stringify(
  sanitizeResults(
    {
      generated_by: 'tests/tools/mercury-qualification/run-stock-hermes.mjs',
      hermes_ref: hermesRef,
      python_version: pythonVersion,
      results
    },
    ids
  ),
  null,
  2
)
const problems = assertPublishable(text, [API_KEY])
writeFileSync(join(out, 'results.json'), text)
if (problems.length) {
  console.error('sanitization check failed:', problems)
  process.exitCode = 2
}

const removed = roots.map(({ label, root }) => {
  if (!opts['keep-root']) removeDisposableRoot(root)
  return { label, removed: !existsSync(root) }
})
writeFileSync(
  join(out, 'cleanup.json'),
  JSON.stringify(
    { disposable_roots_removed: removed, all_removed: removed.every((r) => r.removed) },
    null,
    2
  )
)
console.log(`removed disposable roots: ${removed.every((r) => r.removed)}`)

// open keep-alive sockets from finished gateways would otherwise hold the event loop past completion
process.exit(process.exitCode ?? 0)
