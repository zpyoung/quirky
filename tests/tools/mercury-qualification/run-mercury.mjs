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
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  createDisposableRoot,
  removeDisposableRoot,
  writeSandboxProfile,
  listTree,
  processTree
} from './gateway-process.mjs'
import { FakeProvider, FakeQuirkyMcp } from './fake-services.mjs'
import { GatewayClient, mintTicket } from './gateway-client.mjs'
import {
  makeProfile,
  seedBots,
  launchOwner,
  nativeSocket,
  privateSocket,
  createSession,
  runTurn
} from './mercury-profiles.mjs'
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
  if (fixtures.has(key)) return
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
  if (opts.only && !opts.only.split(',').includes(id)) return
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
  if (!cond) failures.push(label)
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
    const mirrored = b.eventsFor(sid).some((e) => e.type === 'message.complete')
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
    const slow = await a.call('prompt.submit', {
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
    headers: { Authorization: 'Bearer ' + 'x'.repeat(40) }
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

await scenario('M06', 'Two bots keep isolated memories inside one Avatar profile', async () => {
  const failures = []
  const partial = []
  const botRoot = makeProfile(root, 'botroot')
  seedBots(botRoot, ['bot-a', 'bot-b'])
  const owner = await launch(botRoot, 'botroot')
  const p = await privateSocket(owner)
  const listed = await recorded(p, 'bots.list')
  const bots = listed.result?.bots ?? []
  check(bots.length === 2, `bots.list returned ${bots.length}`, failures)
  const facts = {}
  const sessions = {}
  for (const bot of bots) {
    const factId = `${bot.name}-fact`
    provider.registerFact(factId, `MQ-FACT-${bot.name.toUpperCase()}-${randomUUID().slice(0, 8)}`)
    facts[bot.name] = factId
    const opened = await recorded(p, 'bots.open', { bot_id: bot.id })
    sessions[bot.name] = opened.result?.session_id
    await p.request('session.resume', { session_id: sessions[bot.name] })
    const r = await runTurn(p, sessions[bot.name], `[[mq:remember fact=${factId}]] Remember.`)
    check(r.text === 'MEMORY_STORED', `${bot.name} memory turn said ${r.text}`, failures)
  }
  const seen = {}
  for (const bot of bots) {
    const r = await runTurn(p, sessions[bot.name], '[[mq:recall]] What do you know?')
    seen[bot.name] = r.text
    const own = facts[bot.name]
    const other = Object.values(facts).find((f) => f !== own)
    check(r.text?.includes(own), `${bot.name} cannot recall its own memory`, failures)
    check(!r.text?.includes(other), `${bot.name} sees the other bot's memory`, failures)
  }
  const avatarSession = await createSession(p, workspace, 'Owner view')
  const ownerRecall = await runTurn(p, avatarSession.session_id, '[[mq:recall]] What do you know?')
  check(
    !Object.values(facts).some((f) => ownerRecall.text?.includes(f)),
    'profile owner session sees bot memories',
    failures
  )
  const leaks = provider.requests.filter(
    (r) => r.factsSeen.length > 1 && r.factsSeen.some((f) => f.startsWith('bot-'))
  )
  check(
    leaks.length === 0,
    `${leaks.length} provider requests carried more than one bot's memory`,
    failures
  )
  const files = Object.fromEntries(
    bots.map((b) => [
      b.name,
      existsSync(join(botRoot, 'profiles', b.name, 'memories', 'MEMORY.md'))
    ])
  )
  partial.push(
    'bots were registered by seeding bots.json because the gateway exposes no bot creation RPC'
  )
  p.close()
  await owner.stop()
  return {
    status: statusFrom(failures, partial),
    evidence: {
      failures,
      seen,
      owner_recall: ownerRecall.text,
      per_bot_memory_files: files,
      provider_requests_with_cross_bot_facts: leaks.length,
      profile_layout: listTree(botRoot).filter((l) => !l.includes('sessions/'))
    },
    notes: partial.join('; ')
  }
})

await scenario(
  'M07',
  'Reviewed skill revision: propose, review, approve, edit with revision fence',
  async () => {
    const failures = []
    const p = await privateSocket(avatar)
    const s = await createSession(p, workspace, 'Skills')
    const proposed = await runTurn(p, s.session_id, '[[mq:skill name=mq-review rev=1]] Propose.')
    check(
      proposed.text === 'SKILL_PROPOSED',
      `create proposal turn said ${proposed.text}`,
      failures
    )
    const skillFile = join(avatarDir, 'skills', 'mq-review', 'SKILL.md')
    const list1 = await recorded(p, 'skill.review.list')
    const review1 = (list1.result?.reviews ?? [])[0]
    check(!!review1, 'no pending review after proposal', failures)
    const get1 = await recorded(p, 'skill.review.get', { proposal_id: review1?.id })
    const stale = await p.call('skill.review.approve', {
      proposal_id: review1?.id,
      expected_revision: (review1?.revision ?? 1) + 99
    })
    record('skill.review.approve', { stale: true }, stale)
    check(!!stale.error, 'approval with a stale review revision was accepted', failures)
    const ok1 = await recorded(p, 'skill.review.approve', {
      proposal_id: review1?.id,
      expected_revision: review1?.revision
    })
    check(
      ok1.result?.status === 'approved',
      `approve reply ${JSON.stringify(ok1.result ?? ok1.error)}`,
      failures
    )
    const edit = await runTurn(p, s.session_id, '[[mq:skill name=mq-review rev=2 edit=1]] Revise.')
    const list2 = await p.call('skill.review.list')
    const review2 = (list2.result?.reviews ?? [])[0]
    const reject = review2
      ? await recorded(p, 'skill.review.reject', {
          proposal_id: review2.id,
          expected_revision: review2.revision
        })
      : null
    const edit2 = await runTurn(
      p,
      s.session_id,
      '[[mq:skill name=mq-review rev=3 edit=1]] Revise again.'
    )
    const list3 = await p.call('skill.review.list')
    const review3 = (list3.result?.reviews ?? [])[0]
    const ok3 = review3
      ? await p.call('skill.review.approve', {
          proposal_id: review3.id,
          expected_revision: review3.revision
        })
      : null
    const managedDirs = listTree(avatarDir)
      .filter((l) => /skill/i.test(l))
      .slice(0, 40)
    p.close()
    check(!!review2 && !reject?.error, 'edit proposal could not be rejected', failures)
    check(!!review3 && !ok3?.error, 'second edit could not be approved', failures)
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        outcome: {
          staged_for_review: !!review1,
          approved_applied: ok1.result?.status === 'approved',
          stale_refused: !!stale.error
        },
        create_turn: proposed.text,
        edit_turn: edit.text,
        edit2_turn: edit2.text,
        stale_approval: stale.error?.data?.reason ?? null,
        review_change_shape: shapeOf(get1.result),
        skill_paths: managedDirs,
        skill_file_present: existsSync(skillFile)
      }
    }
  }
)

await scenario(
  'M08',
  'Bounded delegation: children run, depth and fan-out are capped',
  async () => {
    const failures = []
    const a = await nativeSocket(avatar)
    const s = await createSession(a, workspace, 'Delegation')
    const before = provider.requests.length
    const two = await runTurn(a, s.session_id, '[[mq:delegate tasks=2]] Fan out.', {
      timeoutMs: 90_000
    })
    const children = provider.requests
      .slice(before)
      .filter((r) => r.subagent && r.scenario === 'child')
    check(two.text === 'DELEGATION_OK', `delegation turn said ${two.text}`, failures)
    check(children.length === 2, `${children.length} child requests for 2 tasks`, failures)
    const childTools = children[0]?.tools ?? []
    const before2 = provider.requests.length
    const deep = await runTurn(a, s.session_id, '[[mq:delegate child=child-recurse]] Go deep.', {
      timeoutMs: 90_000
    })
    const deepReqs = provider.requests.slice(before2).filter((r) => r.subagent)
    const grandchildren = deepReqs.filter((r) => r.scenario === 'child')
    check(
      grandchildren.length === 0,
      `depth cap allowed ${grandchildren.length} grandchild requests`,
      failures
    )
    const before3 = provider.requests.length
    const wide = await runTurn(a, s.session_id, '[[mq:delegate tasks=7]] Too wide.', {
      timeoutMs: 90_000
    })
    const wideChildren = provider.requests.slice(before3).filter((r) => r.subagent).length
    check(wideChildren <= 6, `${wideChildren} children started for 7 tasks`, failures)
    a.close()
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        outcome: {
          children: children.length,
          depth_capped: grandchildren.length === 0,
          fanout_capped: wideChildren <= 6
        },
        two_tasks: two.text,
        child_requests: children.length,
        child_offered_delegate_task: childTools.includes('delegate_task'),
        deep: deep.text,
        grandchild_requests: grandchildren.length,
        seven_tasks: wide.text,
        seven_task_children: wideChildren
      }
    }
  }
)

await scenario(
  'M09',
  'Quirky MCP pipeline proposal: approval gate, single effect, denial',
  async () => {
    const failures = []
    const mcp = await new FakeQuirkyMcp('avatar').listen()
    const dir = makeProfile(root, 'mcp', { mcpUrl: mcp.url })
    const owner = await launch(dir, 'mcp')
    const a = await nativeSocket(owner)
    const s = await createSession(a, workspace, 'Pipeline')
    const ok = await runTurn(a, s.session_id, '[[mq:mcp]] Propose the pipeline.', {
      decide: () => 'once',
      submission: 'mcp-once'
    })
    const offered = provider.forScenario('mcp')[0]?.tools ?? []
    check(
      offered.includes('mcp__quirky_pipeline_propose'),
      `MCP tool not offered: ${offered.join(',')}`,
      failures
    )
    check(ok.text === 'PIPELINE_RAN', `approved MCP turn said ${ok.text}`, failures)
    check(ok.approvals.length === 1, `MCP call asked ${ok.approvals.length} approvals`, failures)
    const afterOk = mcp.calls.length
    check(afterOk === 1, `${afterOk} MCP effects for one approved call`, failures)
    const retry = await a.call('prompt.submit', {
      session_id: s.session_id,
      submission_id: 'mcp-once',
      text: '[[mq:mcp]] Propose the pipeline.'
    })
    await new Promise((r) => setTimeout(r, 1000))
    check(mcp.calls.length === afterOk, 'submission retry repeated the MCP effect', failures)
    const denied = await runTurn(a, s.session_id, '[[mq:mcp]] Propose again.', {
      decide: () => 'deny'
    })
    check(denied.text === 'PIPELINE_DENIED', `denied MCP turn said ${denied.text}`, failures)
    check(mcp.calls.length === afterOk, 'denied MCP call still reached the server', failures)
    a.close()
    await owner.stop()
    await mcp.close()
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        outcome: {
          effects: mcp.calls.length,
          approval_gate: ok.approvals.length === 1 && denied.text === 'PIPELINE_DENIED'
        },
        offered_mcp_tools: offered.filter((t) => t.startsWith('mcp__')),
        mcp_effects: mcp.calls.length,
        mcp_rpc_sequence: [...new Set(mcp.rpc)],
        retry_admission_reused: retry.result?.admission_id === ok.reply.admission_id
      }
    }
  }
)

await scenario(
  'M10',
  'Tool denial by profile policy hides and refuses disabled tools',
  async () => {
    const failures = []
    const dir = makeProfile(root, 'restricted', {
      settings: { terminal_tools: false, file_tools: false, memory_tool: false, skill_tools: false }
    })
    const owner = await launch(dir, 'restricted')
    const a = await nativeSocket(owner)
    const s = await createSession(a, workspace, 'Restricted')
    const r = await runTurn(a, s.session_id, '[[mq:terminal file=mq-restricted.txt]] Try.', {
      decide: () => 'once'
    })
    const req = provider.requests.filter((x) => x.auth === 'mq-key-restricted')
    const offered = req[0]?.tools ?? []
    check(!offered.includes('terminal'), 'disabled terminal tool still offered', failures)
    check(!existsSync(join(workspace, 'mq-restricted.txt')), 'disabled tool still ran', failures)
    check(r.text === 'TOOL_DENIED', `forced disabled-tool call said ${r.text}`, failures)
    a.close()
    await owner.stop()
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        outcome:
          !offered.includes('terminal') && !existsSync(join(workspace, 'mq-restricted.txt'))
            ? 'denied_no_effect'
            : 'ran',
        offered_tools: offered,
        forced_call: r.text,
        approvals_asked: r.approvals.length
      }
    }
  }
)

await scenario(
  'M11',
  'Scheduled wake fires once and manual trigger retries are idempotent',
  async () => {
    const failures = []
    const p = await privateSocket(avatar)
    const created = await recorded(p, 'cron.manage', {
      action: 'create',
      name: 'mq-wake',
      prompt: '[[mq:wake]] Wake up.',
      schedule: 'in 1m',
      deliver: 'local'
    })
    const jobId = created.result?.job_id
    check(!!jobId, `cron create reply ${JSON.stringify(created.result ?? created.error)}`, failures)
    const t0 = Date.now()
    while (provider.forScenario('wake').length === 0 && Date.now() - t0 < 110_000)
      await new Promise((r) => setTimeout(r, 1000))
    const firedAfterS = provider.forScenario('wake').length
      ? Math.round((Date.now() - t0) / 1000)
      : null
    check(firedAfterS !== null, 'scheduled job never fired', failures)
    await new Promise((r) => setTimeout(r, 35_000))
    const scheduledCount = provider.forScenario('wake').length
    check(
      scheduledCount === 1,
      `one-shot job reached the provider ${scheduledCount} times`,
      failures
    )
    const every = await p.call('cron.manage', {
      action: 'create',
      name: 'mq-manual',
      prompt: '[[mq:wake]] Manual.',
      schedule: '0 9 1 1 *',
      deliver: 'local'
    })
    const manualId = every.result?.job_id
    const t1 = await recorded(p, 'cron.trigger', { job_id: manualId, request_id: 'mq-trigger-1' })
    await new Promise((r) => setTimeout(r, 3000))
    const t2 = await p.call('cron.trigger', { job_id: manualId, request_id: 'mq-trigger-1' })
    await new Promise((r) => setTimeout(r, 3000))
    const afterTrigger = provider.forScenario('wake').length
    check(
      t1.result?.run_id && t1.result.run_id === t2.result?.run_id,
      'trigger retry produced a different run',
      failures
    )
    check(
      afterTrigger === scheduledCount + 1,
      `two identical triggers produced ${afterTrigger - scheduledCount} runs`,
      failures
    )
    const inbox = await p.call('inbox.list', { limit: 10 })
    const list = await p.call('cron.manage', { action: 'list' })
    p.close()
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        outcome: { scheduled_runs: scheduledCount, trigger_runs: afterTrigger - scheduledCount },
        fired_after_s: firedAfterS,
        scheduled_runs: scheduledCount,
        trigger_runs: afterTrigger - scheduledCount,
        trigger_status: t1.result?.status ?? null,
        delivery: sanitize(t1.result?.delivery ?? null, ids),
        inbox_items: inbox.result?.total_count ?? null,
        jobs_listed: list.result?.count ?? null
      }
    }
  }
)

await scenario(
  'M12',
  'Crash mid-turn: no automatic replay, unknown outcome held until resolved',
  async () => {
    const failures = []
    const dir = makeProfile(root, 'crash')
    let owner = await launch(dir, 'crash')
    const a = await nativeSocket(owner)
    const s = await createSession(a, workspace, 'Crash')
    const from = a.events.length
    const sub = await a.request('prompt.submit', {
      session_id: s.session_id,
      submission_id: 'crash-slow',
      text: '[[mq:slow]] crash me'
    })
    await a.waitEvent((e) => e.session_id === s.session_id && e.type === 'message.delta', 15_000, {
      fromIndex: from
    })
    const providerBefore = provider.forScenario('slow').length
    owner.child.kill('SIGKILL')
    await new Promise((r) => owner.child.once('exit', r))
    owner = await launch(dir, 'crash')
    const b = await nativeSocket(owner)
    const resumed = await b.request('session.resume', { session_id: s.session_id })
    const receipt = await recorded(b, 'prompt.receipt', {
      session_id: s.session_id,
      admission_id: sub.admission_id,
      include_result: true
    })
    await new Promise((r) => setTimeout(r, 2000))
    check(
      provider.forScenario('slow').length === providerBefore,
      'owner replayed the crashed turn to the provider',
      failures
    )
    const blocked = await b.call('prompt.submit', {
      session_id: s.session_id,
      submission_id: 'crash-after',
      text: '[[mq:hello reply=AFTER]]'
    })
    const generation = receipt.result?.execution_generation ?? resumed.execution_generation
    const resolve = await recorded(b, 'prompt.resolve_unknown', {
      session_id: s.session_id,
      admission_id: sub.admission_id,
      execution_generation: generation
    })
    await new Promise((r) => setTimeout(r, 2000))
    const after = await b.call('prompt.receipt', {
      session_id: s.session_id,
      admission_id: sub.admission_id,
      include_result: true
    })
    b.close()
    a.close()
    await owner.stop()
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        receipt_after_crash: sanitize(receipt.result ?? receipt.error, ids),
        submit_while_unknown: sanitize(blocked.result ?? blocked.error, ids),
        resolve: sanitize(resolve.result ?? resolve.error, ids),
        receipt_after_resolve: after.result?.status ?? null
      }
    }
  }
)

await scenario(
  'M13',
  'Runtime dependencies: no Python, no personal home, loopback only',
  async () => {
    const failures = []
    const pid = avatar.child.pid
    const tree = processTree(pid)
    let lsof = ''
    try {
      lsof = execFileSync('/usr/sbin/lsof', ['-n', '-P', '-p', String(pid)], { encoding: 'utf8' })
    } catch (e) {
      lsof = String(e.stdout ?? '')
    }
    const files = [
      ...new Set(
        lsof
          .split('\n')
          .slice(1)
          .map((l) => l.split(/\s+/).slice(8).join(' '))
          .filter(Boolean)
      )
    ]
    const outside = files.filter(
      (f) =>
        f.startsWith('/') &&
        !f.startsWith(root) &&
        !f.startsWith('/private' + root) &&
        !/^\/(usr\/lib|System|dev|private\/var\/db\/timezone|Library\/Preferences\/Logging)/.test(f)
    )
    check(
      !files.some((f) => /python/i.test(f)),
      'gateway has a Python file open or mapped',
      failures
    )
    check(tree.length === 1, `gateway has ${tree.length - 1} child processes while idle`, failures)
    const nets = lsof.split('\n').filter((l) => /TCP|UDP/.test(l))
    const nonLoopback = nets.filter((l) => !/127\.0\.0\.1|localhost|\[::1\]/.test(l))
    check(nonLoopback.length === 0, 'non-loopback socket open', failures)
    writeFileSync(
      join(out, 'fixtures', 'runtime-open-files.json'),
      JSON.stringify(
        sanitize({ files, outside_disposable_root: outside, sockets: nets }, ids),
        null,
        2
      )
    )
    return {
      status: statusFrom(failures),
      evidence: {
        failures,
        sandboxed: true,
        sandbox_denies: [
          'python* / pip / uv / hermes-python-host exec',
          '/Users, /opt/homebrew, /usr/local, Python.framework, /Applications',
          'all non-loopback network'
        ],
        child_processes: tree.length - 1,
        open_files_outside_root: sanitize(outside, ids),
        sockets: nets.length
      }
    }
  }
)

// ---------------------------------------------------------------------------------------------
for (const o of owners) await o.stop().catch(() => {})
await provider.close()

writeFileSync(
  join(out, 'provider-requests.json'),
  JSON.stringify(
    sanitizeResults(
      provider.requests.map(({ arrivedAt, closedEarlyAt, ...r }) => ({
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
