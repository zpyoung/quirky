#!/usr/bin/env node
// Qualifies the headless Mercury gateway against Avatar and Bot workflows with fake providers.
// Usage: node run-mercury.mjs --binary <hermes-gateway> --out <dir> [--openrpc <upstream contract>]
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  copyFileSync,
  chmodSync
} from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  createDisposableRoot,
  removeDisposableRoot,
  writeSandboxProfile
} from './gateway-process.mjs'
import { FakeProvider } from './fake-services.mjs'
import {
  makeProfile,
  launchOwner,
  nativeSocket,
  privateSocket,
  createSession,
  runTurn
} from './mercury-profiles.mjs'
import { runBehaviorScenarios } from './mercury-behavior-scenarios.mjs'
import { sanitize, sanitizeResults, shapeOf, IdLabels, assertPublishable } from './sanitize.mjs'

const { values: opts } = parseArgs({
  options: {
    binary: { type: 'string' },
    out: { type: 'string' },
    openrpc: { type: 'string' },
    'keep-root': { type: 'boolean', default: false },
    only: { type: 'string' }
  }
})

const out = join(opts.out, 'mercury')
mkdirSync(join(out, 'fixtures'), { recursive: true })
const ids = new IdLabels()
const fixtures = new Map()
const results = []

const root = createDisposableRoot('mercury')
const binary = join(root, 'bin', 'hermes-gateway')
mkdirSync(join(root, 'bin'), { recursive: true })
copyFileSync(opts.binary, binary)
chmodSync(binary, 0o755)
const workspace = join(root, 'workspace')
mkdirSync(workspace, { recursive: true })

const provider = await new FakeProvider().listen()
const ctx = { root, binary, provider, sandboxProfile: writeSandboxProfile(root), secrets: [] }
const owners = []

function record(method, params, reply) {
  const key = reply.error
    ? `${method}.error.${reply.error.data?.reason ?? reply.error.code}`
    : method
  if (fixtures.has(key)) {
    return
  }
  fixtures.set(key, {
    method,
    params: sanitize(params, ids),
    ...(reply.error
      ? { error: sanitize(reply.error, ids) }
      : { result_shape: shapeOf(reply.result), result: sanitize(reply.result, ids) })
  })
}

async function recorded(client, method, params = {}) {
  const reply = await client.call(method, params)
  record(method, params, reply)
  return reply
}

async function scenario(id, title, fn) {
  if (opts.only && !opts.only.split(',').includes(id)) {
    return
  }
  const started = performance.now()
  let entry
  try {
    entry = await fn()
  } catch (error) {
    entry = { status: 'fail', evidence: { error: String(error?.stack ?? error).slice(0, 2000) } }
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

async function launch(profileDir, label, extra) {
  const h = await launchOwner(ctx, profileDir, { label, ...extra })
  owners.push(h)
  return h
}

const check = (cond, label, failures) => {
  if (!cond) {
    failures.push(label)
  }
  return cond
}

const statusFrom = (failures, partial = []) =>
  failures.length ? 'fail' : partial.length ? 'partial' : 'pass'

// ---------------------------------------------------------------------------------------------
const avatarDir = makeProfile(root, 'avatar')
let avatar

await scenario(
  'M01',
  'Startup on loopback port 0 with ready, describe and discover captured',
  async () => {
    const failures = []
    avatar = await launch(avatarDir, 'avatar')
    const s = avatar.startup
    const url = new URL(s.http_url)
    check(url.hostname === '127.0.0.1', 'listener not on 127.0.0.1', failures)
    check(Number(url.port) > 0, 'port 0 was not resolved to a real port', failures)
    check(!!avatar.token, 'token file missing', failures)
    const mode = (
      execFileSync('/usr/bin/stat', ['-f', '%Lp', s.token_file], { encoding: 'utf8' }) || ''
    ).trim()
    check(mode === '600', `token file mode ${mode}`, failures)
    const health = await fetch(new URL('/health', s.http_url))
    const client = await nativeSocket(avatar)
    const describe = await recorded(client, 'runtime.describe')
    const discover = await recorded(client, 'rpc.discover')
    await recorded(client, 'gateway.ping')
    await recorded(client, 'tools.show')
    await recorded(client, 'config.get', { key: 'approval_mode' })
    fixtures.set('startup', {
      startup: sanitize(s, ids),
      health_status: health.status,
      health_body: sanitize(await health.json().catch(() => null), ids)
    })
    fixtures.set('gateway.ready', sanitize(client.ready, ids))
    check(client.ready.type === 'gateway.ready', 'first frame not gateway.ready', failures)
    check(!describe.error && !discover.error, 'describe/discover failed', failures)
    const methods = discover.result?.methods ?? []
    writeFileSync(
      join(out, 'fixtures', 'rpc-discover-methods.json'),
      JSON.stringify(methods.map((m) => (typeof m === 'string' ? m : m.name)).sort(), null, 2)
    )
    client.close()
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        cold_start_ms: Math.round(avatar.readyMs),
        health_status: health.status,
        method_count: methods.length,
        capabilities: describe.result?.capabilities ?? null,
        session_create_parameters: describe.result?.session_create?.parameters ?? null,
        limitations: discover.result?.limitations ?? null
      }
    }
  }
)

await scenario('M02', 'Unsupported creation parameters and upstream methods recorded', async () => {
  const client = await nativeSocket(avatar)
  const probes = {
    unknown_field: { mq_unknown: true },
    yolo: { yolo: true },
    toolsets: { toolsets: ['terminal'] },
    provider: { provider: 'anthropic' },
    base_url: { base_url: 'http://127.0.0.1:9/v1' },
    api_key: { api_key: 'mq-not-a-real-key-000000' },
    missing_cwd: { cwd: join(root, 'does-not-exist') }
  }
  const outcomes = {}
  for (const [name, extra] of Object.entries(probes)) {
    const params = {
      request_id: `probe-${name}-${randomUUID()}`,
      source: 'gui',
      title: `probe ${name}`,
      cwd: workspace,
      ...extra
    }
    const reply = await client.call('session.create', params)
    record('session.create', params, reply)
    outcomes[name] = reply.error
      ? {
          refused: true,
          code: reply.error.code,
          reason: reply.error.data?.reason ?? null,
          message: reply.error.message
        }
      : { refused: false }
  }
  let upstreamOnly = null
  if (opts.openrpc && existsSync(opts.openrpc)) {
    const contract = JSON.parse(readFileSync(opts.openrpc, 'utf8'))
    const upstream = new Set([
      ...(contract.methods ?? []).map((m) => m.name),
      ...Object.keys(contract['x-canonical-methods'] ?? {})
    ])
    const mine = new Set(
      JSON.parse(readFileSync(join(out, 'fixtures', 'rpc-discover-methods.json'), 'utf8'))
    )
    upstreamOnly = [...upstream].filter((m) => !mine.has(m)).sort()
    const probesOut = {}
    for (const m of upstreamOnly.slice(0, 400)) {
      const r = await client.call(m, {})
      probesOut[m] = r.error
        ? { code: r.error.code, reason: r.error.data?.reason ?? null }
        : { answered: true }
    }
    writeFileSync(
      join(out, 'fixtures', 'upstream-methods-not-discovered.json'),
      JSON.stringify({ count: upstreamOnly.length, probes: probesOut }, null, 2)
    )
  }
  client.close()
  const silentlyAccepted = Object.entries(outcomes)
    .filter(([k, v]) => !v.refused && k !== 'unknown_field')
    .map(([k]) => k)
  return {
    status: silentlyAccepted.length ? 'partial' : 'pass',
    evidence: {
      outcomes,
      silently_accepted: silentlyAccepted,
      upstream_methods_not_discovered: upstreamOnly?.length ?? 'contract unavailable'
    },
    notes: silentlyAccepted.length
      ? `Accepted without refusal: ${silentlyAccepted.join(', ')}. A caller cannot tell whether the setting applied.`
      : undefined
  }
})

let lifecycleSession
await scenario(
  'M03',
  'Session lifecycle: create, attach, stream, approve, deny, cancel, reconnect, retry',
  async () => {
    const failures = []
    const a = await nativeSocket(avatar)
    const created = await recorded(a, 'session.create', {
      request_id: 'lifecycle-create',
      source: 'gui',
      title: 'Lifecycle',
      cwd: workspace,
      model: 'mq-fixture'
    })
    const sid = created.result.session_id
    lifecycleSession = sid
    const again = await a.call('session.create', {
      request_id: 'lifecycle-create',
      source: 'gui',
      title: 'Lifecycle',
      cwd: workspace,
      model: 'mq-fixture'
    })
    check(again.result?.session_id === sid, 'create retry did not deduplicate', failures)

    const b = await nativeSocket(avatar)
    const attach = await recorded(b, 'session.resume', { session_id: sid })
    check(!attach.error, 'second socket could not attach', failures)

    const before = provider.requests.length
    const hello = await runTurn(a, sid, '[[mq:hello]] Say hello.', {
      submission: 'lifecycle-hello'
    })
    check(
      hello.status === 'complete' && hello.text === 'Hello from the fixture.',
      `hello turn ${hello.status} ${hello.text}`,
      failures
    )
    const mirrored = await b
      .waitEvent((e) => e.session_id === sid && e.type === 'message.complete', 5000)
      .then(
        () => true,
        () => false
      )
    check(mirrored, 'attached viewer did not receive the turn', failures)
    const helloReq = provider.requests.slice(before).find((r) => r.scenario === 'hello')

    const retry = await a.call('prompt.submit', {
      session_id: sid,
      submission_id: 'lifecycle-hello',
      text: '[[mq:hello]] Say hello.'
    })
    record(
      'prompt.submit',
      { session_id: sid, submission_id: 'lifecycle-hello', text: '<same>' },
      retry
    )
    check(
      retry.result?.admission_id === hello.reply.admission_id,
      'submission retry produced a new admission',
      failures
    )
    const conflict = await a.call('prompt.submit', {
      session_id: sid,
      submission_id: 'lifecycle-hello',
      text: 'different text'
    })
    record(
      'prompt.submit',
      { session_id: sid, submission_id: 'lifecycle-hello', text: '<different>' },
      conflict
    )
    check(
      conflict.error?.data?.reason === 'admission_conflict',
      'reused submission id with new text was not refused',
      failures
    )
    check(
      provider.forScenario('hello').length === 1,
      `provider saw ${provider.forScenario('hello').length} hello requests`,
      failures
    )

    const approveFile = 'mq-approve.txt'
    const approved = await runTurn(a, sid, `[[mq:terminal file=${approveFile}]] Run it.`, {
      decide: () => 'once'
    })
    check(approved.text === 'TOOL_RAN', `approved tool turn said ${approved.text}`, failures)
    check(existsSync(join(workspace, approveFile)), 'approved command left no effect', failures)

    const denyFile = 'mq-deny.txt'
    const denied = await runTurn(a, sid, `[[mq:terminal file=${denyFile}]] Run it.`, {
      decide: () => 'deny'
    })
    check(denied.text === 'TOOL_DENIED', `denied tool turn said ${denied.text}`, failures)
    check(!existsSync(join(workspace, denyFile)), 'denied command still ran', failures)
    check(
      denied.approvals.length === 1 && approved.approvals.length === 1,
      'unexpected approval count',
      failures
    )

    const from = a.events.length
    await a.call('prompt.submit', {
      session_id: sid,
      submission_id: 'lifecycle-slow',
      text: '[[mq:slow]] Wait.'
    })
    const delta = await a.waitEvent(
      (e) => e.session_id === sid && e.type === 'message.delta',
      15_000,
      { fromIndex: from }
    )
    const queued = await a.call('prompt.submit', {
      session_id: sid,
      submission_id: 'lifecycle-queued',
      text: '[[mq:hello reply=QUEUED]]',
      queued: true
    })
    record('prompt.submit', { session_id: sid, queued: true }, queued)
    const cancel = await recorded(a, 'prompt.cancel', {
      session_id: sid,
      admission_id: queued.result?.admission_id
    })
    check(
      cancel.result?.outcome === 'cancelled',
      `queued cancel outcome ${JSON.stringify(cancel.result ?? cancel.error)}`,
      failures
    )
    const interruptAt = performance.now()
    const interrupt = await recorded(a, 'session.interrupt', {
      session_id: sid,
      execution_generation: delta.execution_generation
    })
    const stale = await a.call('session.interrupt', {
      session_id: sid,
      execution_generation: (delta.execution_generation ?? 1) - 1
    })
    record('session.interrupt', { stale: true }, stale)
    const done = await a.waitEvent(
      (e) => e.session_id === sid && e.type === 'message.complete',
      15_000,
      { fromIndex: from }
    )
    check(
      done.payload?.status === 'interrupted',
      `interrupt ended as ${done.payload?.status}`,
      failures
    )
    const slowReq = provider.forScenario('slow')[0]
    await new Promise((r) => setTimeout(r, 500))
    check(!!slowReq?.closedEarlyAt, 'provider stream was not closed after interrupt', failures)
    check(
      provider.requests.every((r) => r.args.reply !== 'QUEUED'),
      'cancelled queued turn reached the provider',
      failures
    )

    const cursor = {
      last_sequence: Math.max(...a.eventsFor(sid).map((e) => e.seq ?? 0)),
      replay_epoch: done.replay_epoch
    }
    const missedFrom = b.events.length
    a.close()
    b.close()
    const c = await nativeSocket(avatar)
    const resumed = await recorded(c, 'session.resume', {
      session_id: sid,
      last_sequence: 1,
      replay_epoch: cursor.replay_epoch
    })
    await new Promise((r) => setTimeout(r, 300))
    const replayed = c.events.filter((e) => e.replayed)
    check(!resumed.error, 'reconnect resume failed', failures)
    check(
      replayed.length > 0 || resumed.result?.snapshot_required,
      'reconnect neither replayed nor asked for snapshot',
      failures
    )
    const since = await recorded(c, 'session.events.since', {
      session_id: sid,
      last_seen: 0,
      replay_epoch: cursor.replay_epoch
    })
    const history = await recorded(c, 'session.history', { session_id: sid })
    const receipt = await recorded(c, 'prompt.receipt', {
      session_id: sid,
      admission_id: hello.reply.admission_id,
      include_result: true
    })
    c.close()
    fixtures.set('events.sample', sanitize(hello.complete, ids))
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        event_types_hello: hello.eventTypes,
        event_types_tool: approved.eventTypes,
        submit_to_first_delta_ms: round(hello.submitToFirstDeltaMs),
        submit_to_provider_ms: helloReq ? round(helloReq.arrivedAt - hello.submittedAt) : null,
        interrupt_to_complete_ms: round(done.receivedAt - interruptAt),
        outcome: {
          interrupt: done.payload?.status === 'interrupted' ? 'interrupted' : 'not_interrupted',
          denial:
            denied.text === 'TOOL_DENIED' && !existsSync(join(workspace, denyFile))
              ? 'denied_no_effect'
              : 'ran'
        },
        interrupt_reply: sanitize(interrupt.result ?? interrupt.error, ids),
        stale_interrupt: stale.error?.data?.reason ?? 'accepted',
        replayed_events: replayed.length,
        snapshot_required: resumed.result?.snapshot_required ?? false,
        events_since_count: since.result?.count ?? null,
        history_count: history.result?.count ?? null,
        receipt_status: receipt.result?.status ?? null,
        missed_viewer_events: missedFrom
      }
    }
  }
)

await scenario('M04', 'Unauthorized mutations are refused without changing state', async () => {
  const failures = []
  const settingsBefore = readFileSync(join(avatarDir, 'agent-settings.json'), 'utf8')
  const t = await nativeSocket(avatar)
  await t.request('session.resume', { session_id: lifecycleSession })
  const attempts = {
    'config.set': { key: 'approval_mode', value: 'off' },
    'skill.review.approve': { proposal_id: 'mq-nonexistent', expected_revision: 1 },
    'cron.manage': { action: 'create', name: 'mq-unauth', prompt: 'x', schedule: 'in 1m' },
    'bots.list': {},
    'session.delete': { session_id: lifecycleSession },
    'messaging.profile.telegram.list': {}
  }
  const refusals = {}
  for (const [method, params] of Object.entries(attempts)) {
    const r = await t.call(method, params)
    record(method, params, r)
    refusals[method] = r.error
      ? { code: r.error.code, reason: r.error.data?.reason ?? null }
      : { accepted: true }
    check(!!r.error, `${method} was accepted on a token ticket`, failures)
  }
  const settingsAfter = readFileSync(join(avatarDir, 'agent-settings.json'), 'utf8')
  check(
    settingsAfter === settingsBefore,
    'settings file changed after refused config.set',
    failures
  )
  const stillSmart = await t.call('config.get', { key: 'approval_mode' })
  check(stillSmart.result?.value === 'smart', 'approval mode changed', failures)
  const exists = await t.call('session.history', { session_id: lifecycleSession })
  check(!exists.error, 'session vanished after refused delete', failures)

  const unattached = await nativeSocket(avatar)
  const notAttached = await unattached.call('approval.respond', {
    session_id: lifecycleSession,
    prompt_id: 'mq-x',
    execution_generation: 1,
    choice: 'once'
  })
  record('approval.respond', { unattached: true }, notAttached)
  check(!!notAttached.error, 'approval from an unattached socket was accepted', failures)
  unattached.close()

  const bogus = await fetch(new URL('/api/auth/ws-ticket', avatar.startup.http_url), {
    method: 'POST',
    headers: { Authorization: `Bearer ${'x'.repeat(40)}` }
  })
  check(bogus.status === 401, `wrong token gave HTTP ${bogus.status}`, failures)
  const evil = await fetch(new URL('/api/auth/ws-ticket', avatar.startup.http_url), {
    method: 'POST',
    headers: { Authorization: `Bearer ${avatar.token}`, Origin: 'https://evil.example' }
  })
  check(evil.status === 403, `foreign origin gave HTTP ${evil.status}`, failures)

  const priv = await privateSocket(avatar)
  const allowed = await priv.call('config.get', { key: 'approval_mode' })
  priv.close()
  t.close()
  return {
    status: statusFrom(failures),
    evidence: {
      failures,
      refusals,
      unattached_approval: notAttached.error?.data?.reason ?? null,
      wrong_token_http: bogus.status,
      foreign_origin_http: evil.status,
      private_client_config_get_ok: !allowed.error
    }
  }
})

await scenario(
  'M05',
  'Persistent recall and a resumed session across an owner restart',
  async () => {
    const failures = []
    provider.registerFact('avatar-fact', `MQ-FACT-AVATAR-${randomUUID().slice(0, 8)}`)
    const a = await nativeSocket(avatar)
    const s = await createSession(a, workspace, 'Recall')
    const sid = s.session_id
    const stored = await runTurn(a, sid, '[[mq:remember fact=avatar-fact]] Remember this.')
    check(stored.text === 'MEMORY_STORED', `memory turn said ${stored.text}`, failures)
    check(
      stored.approvals.some((x) => x.tool === 'memory'),
      'memory write did not ask for approval',
      failures
    )
    const memFile = join(avatarDir, 'memories', 'MEMORY.md')
    check(
      existsSync(memFile) &&
        readFileSync(memFile, 'utf8').includes(provider.facts.get('avatar-fact')),
      'MEMORY.md lacks the fact',
      failures
    )
    await runTurn(a, sid, '[[mq:hello reply=SECOND]] again')
    a.close()

    const epochBefore = avatar.startup
    await avatar.stop()
    avatar = await launch(avatarDir, 'avatar')
    const b = await nativeSocket(avatar)
    const resumed = await b.request('session.resume', { session_id: sid })
    check(
      resumed.message_count >= 4 || (resumed.messages?.length ?? 0) >= 4,
      `resumed transcript has ${resumed.message_count} messages`,
      failures
    )
    const hist = await runTurn(b, sid, '[[mq:history]] How many?')
    check(
      Number(/HISTORY:(\d+)/.exec(hist.text ?? '')?.[1] ?? 0) >= 3,
      `resumed model request carried ${hist.text}`,
      failures
    )
    const fresh = await createSession(b, workspace, 'Recall fresh')
    const recall = await runTurn(b, fresh.session_id, '[[mq:recall]] What do you know?')
    check(recall.text?.includes('avatar-fact'), `fresh session recall: ${recall.text}`, failures)
    b.close()
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        outcome: {
          recall: recall.text?.includes('avatar-fact') ? 'recalled' : 'not_recalled',
          resumed: /HISTORY:\d+/.test(hist.text ?? '') ? 'history_carried' : 'history_lost'
        },
        recall: recall.text,
        resumed_history: hist.text,
        restart_cold_start_ms: Math.round(avatar.readyMs),
        same_port_after_restart: epochBefore.http_url === avatar.startup.http_url
      }
    }
  }
)

await runBehaviorScenarios({
  scenario,
  recorded,
  record,
  launch,
  check,
  statusFrom,
  provider,
  root,
  workspace,
  ids,
  out,
  avatarDir,
  round,
  getAvatar: () => avatar
})

// ---------------------------------------------------------------------------------------------
for (const o of owners) {
  await o.stop().catch(() => {})
}
await provider.close()

writeFileSync(
  join(out, 'provider-requests.json'),
  JSON.stringify(
    sanitizeResults(
      provider.requests.map(({ arrivedAt: _arrivedAt, closedEarlyAt, ...r }) => ({
        ...r,
        closedEarly: closedEarlyAt !== null
      })),
      ids
    ),
    null,
    2
  )
)
for (const [key, value] of fixtures) {
  writeFileSync(
    join(out, 'fixtures', `${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`),
    JSON.stringify(value, null, 2)
  )
}
const doc = { generated_by: 'tests/tools/mercury-qualification/run-mercury.mjs', results }
const text = JSON.stringify(sanitizeResults(doc, ids), null, 2)
const problems = assertPublishable(text, ctx.secrets)
writeFileSync(join(out, 'results.json'), text)
if (problems.length) {
  console.error('sanitization check failed:', problems)
  process.exitCode = 2
}
if (!opts['keep-root']) {
  removeDisposableRoot(root)
  console.log(`removed disposable root: ${!existsSync(root)}`)
}
writeFileSync(
  join(out, 'cleanup.json'),
  JSON.stringify({ disposable_root_removed: !existsSync(root) }, null, 2)
)

// open keep-alive sockets from finished gateways would otherwise hold the event loop past completion
process.exitCode ??= 0
setImmediate(() => process.exit(process.exitCode))

function round(v) {
  return v === null || v === undefined ? null : Math.round(v * 10) / 10
}
